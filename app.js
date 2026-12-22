(function () {
  const STORAGE_KEY = "sg-guide-saved-places-v1";
  const config = window.GUIDE_CONFIG;
  const groups = window.GUIDE_GROUPS;

  // Flatten helper for lookups
  const allPlaces = [];
  groups.forEach((group) => {
    group.places.forEach((place, idx) => {
      allPlaces.push({ ...place, groupId: group.id, group, indexInGroup: idx + 1 });
    });
  });

  // URL Hash State (preserves group, open place & exact map view on reload/share)
  function readUrlState() {
    const raw = location.hash.startsWith("#") ? location.hash.slice(1) : "";
    const params = new URLSearchParams(raw);
    const groupParam = params.get("group");
    const placeParam = params.get("place");
    const lat = parseFloat(params.get("lat"));
    const lng = parseFloat(params.get("lng"));
    const z = parseFloat(params.get("z"));
    const hasValidGroup =
      groupParam === "all" || groups.some((g) => g.id === groupParam);
    const hasValidPlace =
      Boolean(placeParam) && allPlaces.some((p) => p.id === placeParam);
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(z);
    return {
      groupId: hasValidGroup ? groupParam : groups[0].id,
      placeId: hasValidPlace ? placeParam : null,
      center: hasCoords ? [lat, lng] : null,
      zoom: hasCoords ? z : null,
    };
  }

  let suppressUrlWrite = true;
  function writeUrlState() {
    if (suppressUrlWrite) return;
    const params = new URLSearchParams();
    params.set("group", activeGroupId);
    if (selectedPlaceId) params.set("place", selectedPlaceId);
    if (map) {
      const c = map.getCenter();
      params.set("lat", c.lat.toFixed(5));
      params.set("lng", c.lng.toFixed(5));
      params.set("z", map.getZoom().toFixed(2));
    }
    const nextHash = `#${params.toString()}`;
    if (location.hash !== nextHash) {
      history.replaceState(null, "", nextHash);
    }
  }

  const initialState = readUrlState();

  // State
  let activeGroupId = initialState.groupId;
  let selectedPlaceId = initialState.placeId;
  let hoveredPlaceId = null;
  let savedIds = loadSaved();
  let tileErrorCount = 0;

  // DOM refs
  const titleEl = document.getElementById("guide-title");
  const subtitleEl = document.getElementById("guide-subtitle");
  const groupNavEl = document.getElementById("group-nav");
  const listViewEl = document.getElementById("list-view");
  const detailViewEl = document.getElementById("detail-view");
  const placesListEl = document.getElementById("places-list");
  const groupDescriptionEl = document.getElementById("group-description");
  const savedCountPillEl = document.getElementById("saved-count-pill");
  const placeDetailEl = document.getElementById("place-detail");
  const backBtnEl = document.getElementById("back-btn");
  const backBtnLabelEl = document.getElementById("back-btn-label");
  const fitGroupBtnEl = document.getElementById("fit-group-btn");
  const fitBtnLabelEl = document.getElementById("fit-btn-label");
  const fitBtnDotEl = document.getElementById("fit-btn-dot");
  const offlineBannerEl = document.getElementById("offline-banner");
  const mapToastEl = document.getElementById("map-toast");

  titleEl.textContent = config.title;
  subtitleEl.textContent = config.subtitle;

  // Map setup
  let map = null;
  const markersById = new Map();
  const polygonsById = new Map();
  let markerLayer = null;
  let toastTimer = null;

  if (typeof window.L !== "undefined") {
    map = L.map("map", {
      center: config.defaultCenter,
      zoom: 11.4,
      zoomControl: false,
      scrollWheelZoom: true,
      fadeAnimation: true,
      zoomAnimation: true,
    });

    L.control.zoom({ position: "bottomright" }).addTo(map);

    const tileLayer = L.tileLayer(
      "https://www.onemap.gov.sg/maps/tiles/Default/{z}/{x}/{y}.png",
      {
        attribution:
          '<img src="https://www.onemap.gov.sg/web-assets/images/logo/om_logo.png" style="height:14px;width:14px;vertical-align:middle;margin-right:3px;" alt=""/> <a href="https://www.onemap.gov.sg/" target="_blank" rel="noopener">OneMap</a> &copy; Singapore Land Authority',
        maxZoom: 19,
        minZoom: 11,
      }
    );

    let loadedAnyTile = false;
    tileLayer.on("tileload", () => {
      loadedAnyTile = true;
      tileErrorCount = 0;
      offlineBannerEl.classList.add("hidden");
    });

    tileLayer.on("tileerror", () => {
      tileErrorCount += 1;
      if (!loadedAnyTile && tileErrorCount >= 6) {
        offlineBannerEl.classList.remove("hidden");
      }
    });

    tileLayer.addTo(map);
    markerLayer = L.layerGroup().addTo(map);

    // Always-visible Home Base marker (e.g. near IKEA Alexandra)
    if (config.homeBase) {
      const homeIcon = L.divIcon({
        className: "home-pin-wrapper",
        html: `
          <div class="home-pin" title="${config.homeBase.subtitle}">
            <span class="home-pin-icon">🏨</span>
          </div>
        `,
        iconSize: [32, 32],
        iconAnchor: [16, 16],
      });

      const homeMarker = L.marker(config.homeBase.coords, {
        icon: homeIcon,
        zIndexOffset: 1200,
      }).addTo(map);

      homeMarker.bindTooltip(
        `${config.homeBase.name}<br><small>${config.homeBase.subtitle}</small>`,
        {
          direction: "top",
          offset: [0, -34],
          className: "sg-tooltip",
        }
      );

      homeMarker.on("click", () => {
        map.flyTo(config.homeBase.coords, 15.5, {
          animate: true,
          duration: 0.95,
          easeLinearity: 0.22,
        });
        showToast("🏨 Your hotel · near IKEA Alexandra");
      });
    }
  } else {
    offlineBannerEl.classList.remove("hidden");
  }

  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch {
      return new Set();
    }
  }

  function persistSaved() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...savedIds]));
    } catch {
      // ignore storage errors
    }
  }

  function showToast(text) {
    if (!mapToastEl) return;
    mapToastEl.textContent = text;
    mapToastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      mapToastEl.classList.add("hidden");
    }, 1800);
  }

  function getActivePlaces() {
    if (activeGroupId === "all") return allPlaces;
    return allPlaces.filter((p) => p.groupId === activeGroupId);
  }

  function getActiveGroup() {
    if (activeGroupId === "all") return null;
    return groups.find((g) => g.id === activeGroupId) || null;
  }

  function applyAccentColor() {
    const group = getActiveGroup();
    const color = group ? group.color : "#1F2421";
    document.documentElement.style.setProperty("--accent", color);
    if (fitBtnDotEl) fitBtnDotEl.style.background = color;
    if (fitBtnLabelEl) {
      fitBtnLabelEl.textContent = group ? `Fit ${group.name}` : "Fit all spots";
    }
  }

  function renderGroupNav() {
    groupNavEl.innerHTML = "";

    groups.forEach((group) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "group-pill" + (activeGroupId === group.id ? " active" : "");
      btn.style.setProperty("--pill-color", group.color);
      btn.innerHTML = `
        <span>${group.emoji}</span>
        <span>${group.name}</span>
        <span class="pill-count">${group.places.length}</span>
      `;
      btn.addEventListener("click", () => selectGroup(group.id));
      groupNavEl.appendChild(btn);
    });

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "group-pill" + (activeGroupId === "all" ? " active" : "");
    allBtn.style.setProperty("--pill-color", "#1F2421");
    allBtn.innerHTML = `
      <span>All</span>
      <span class="pill-count">${allPlaces.length}</span>
    `;
    allBtn.addEventListener("click", () => selectGroup("all"));
    groupNavEl.appendChild(allBtn);
  }

  function renderPlacesList() {
    const group = getActiveGroup();
    const places = getActivePlaces();

    groupDescriptionEl.textContent = group
      ? group.description
      : "Every spot across all groups. Click any pin or card to zoom in.";

    if (savedIds.size > 0) {
      savedCountPillEl.textContent = `♥ ${savedIds.size} saved`;
      savedCountPillEl.classList.remove("hidden");
    } else {
      savedCountPillEl.classList.add("hidden");
    }

    placesListEl.innerHTML = "";

    places.forEach((place, i) => {
      const isSaved = savedIds.has(place.id);
      const card = document.createElement("article");
      card.className = "place-card" + (selectedPlaceId === place.id ? " active" : "");
      card.style.setProperty("--card-color", place.group.color);
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");

      const displayIndex = activeGroupId === "all" ? place.group.emoji : String(i + 1);
      const highlightCount = place.highlights ? place.highlights.length : 0;
      const highlightBadge =
        highlightCount === 0
          ? ""
          : `<span class="highlight-preview">${place.group.emoji} ${
              highlightCount === 1 ? "1 pick inside" : `${highlightCount} picks inside`
            }</span>`;

      const tagClass =
        place.tag === "My favourite"
          ? "accent"
          : place.tag === "Near your stay"
          ? "stay"
          : place.tag === "Area to explore"
          ? "area"
          : "";

      card.innerHTML = `
        <div class="place-card-top">
          <div class="place-card-title-wrap">
            <span class="place-index">${displayIndex}</span>
            <div>
              <div class="place-card-name-row">
                <h2 class="place-card-name">${place.name}</h2>
                ${place.tag ? `<span class="place-tag ${tagClass}">${place.tag}</span>` : ""}
              </div>
              <p class="place-card-sub">${place.neighbourhood} · ${place.mrt}</p>
            </div>
          </div>
          <button
            type="button"
            class="card-bookmark-btn ${isSaved ? "saved" : ""}"
            aria-label="${isSaved ? "Remove bookmark" : "Save spot"}"
            title="${isSaved ? "Saved" : "Save for your trip"}"
          >
            ${isSaved ? "♥" : "♡"}
          </button>
        </div>
        ${
          place.note
            ? `<p class="place-card-note">${place.note}</p>`
            : `<p class="place-card-note placeholder">Note coming soon…</p>`
        }
        <div class="place-card-footer">
          ${highlightBadge || "<span></span>"}
          <span class="card-arrow">Zoom &amp; notes →</span>
        </div>
      `;

      const bookmarkBtn = card.querySelector(".card-bookmark-btn");
      bookmarkBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleSaved(place.id);
      });

      card.addEventListener("click", () => selectPlace(place.id));
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectPlace(place.id);
        }
      });

      card.addEventListener("mouseenter", () => setHoveredPlace(place.id));
      card.addEventListener("mouseleave", () => setHoveredPlace(null));

      placesListEl.appendChild(card);
    });
  }

  function renderDetailView(place) {
    const isSaved = savedIds.has(place.id);
    const group = place.group;
    backBtnLabelEl.textContent =
      activeGroupId === "all" ? "Back to all places" : `Back to ${group.name}`;

    const highlightsHtml = (place.highlights || [])
      .map((h) => {
        const badgeHtml =
          h.source === "personal"
            ? `<span class="must-try-badge personal" style="color:${group.color};background:${hexToRgba(group.color, 0.12)}">★ Personal pick</span>`
            : h.source === "famous"
            ? `<span class="must-try-badge famous">Famous online</span>`
            : h.mustTry
            ? `<span class="must-try-badge" style="color:${group.color};background:${hexToRgba(group.color, 0.12)}">Must try</span>`
            : "";

        return `
        <div class="highlight-item">
          <div class="highlight-item-top">
            <span class="highlight-name">${h.name}</span>
            ${badgeHtml}
          </div>
          ${h.stall ? `<div class="highlight-stall">${h.stall}</div>` : ""}
          ${h.note ? `<p class="highlight-note">${h.note}</p>` : ""}
          ${
            h.mapsUrl
              ? `<a class="highlight-map-link" href="${h.mapsUrl}" target="_blank" rel="noopener noreferrer" style="color:${group.color}">Open stall in Google Maps ↗</a>`
              : ""
          }
        </div>
      `;
      })
      .join("");

    placeDetailEl.innerHTML = `
      <div class="detail-card" style="--detail-color: ${group.color}">
        <span class="detail-group-tag" style="background: ${group.color}">
          ${group.emoji} ${group.name}
        </span>
        <h2 class="detail-title">${place.name}</h2>

        <div class="detail-facts">
          <span class="fact-chip">📍 ${place.neighbourhood}</span>
          <span class="fact-chip">🚇 ${place.mrt}</span>
          ${place.hours ? `<span class="fact-chip">🕒 ${place.hours}</span>` : ""}
          ${place.price ? `<span class="fact-chip">${place.price}</span>` : ""}
        </div>

        <div class="note-box ${place.note ? "" : "empty"}">
          <div class="note-box-label">Why I like it</div>
          <p>${
            place.note ||
            "Your personal note goes here — tell me what you'd say and I'll drop it in word for word."
          }</p>
        </div>

        ${
          highlightsHtml
            ? `
          <h3 class="highlights-heading">What's good here</h3>
          <div class="highlights-list">${highlightsHtml}</div>
        `
            : ""
        }

        <div class="detail-actions">
          <a
            class="action-btn primary"
            href="${place.mapsUrl}"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open in Google Maps ↗
          </a>
          <button
            id="detail-save-btn"
            type="button"
            class="action-btn ${isSaved ? "saved" : ""}"
          >
            ${isSaved ? "♥ Saved" : "♡ Save"}
          </button>
        </div>
      </div>
    `;

    const detailSaveBtn = document.getElementById("detail-save-btn");
    if (detailSaveBtn) {
      detailSaveBtn.addEventListener("click", () => toggleSaved(place.id));
    }

    listViewEl.hidden = true;
    detailViewEl.hidden = false;
    detailViewEl.style.animation = "none";
    void detailViewEl.offsetWidth;
    detailViewEl.style.animation = "";
  }

  function showListView() {
    selectedPlaceId = null;
    detailViewEl.hidden = true;
    listViewEl.hidden = false;
    updatePinStates();
    renderPlacesList();
    writeUrlState();
  }

  // Smooth polygon corners using Chaikin's corner-cutting algorithm so areas look organic
  function smoothPolygon(coords, iterations = 3) {
    let pts = coords.slice();
    for (let iter = 0; iter < iterations; iter += 1) {
      const next = [];
      const n = pts.length;
      for (let i = 0; i < n; i += 1) {
        const p0 = pts[i];
        const p1 = pts[(i + 1) % n];
        next.push([p0[0] * 0.75 + p1[0] * 0.25, p0[1] * 0.75 + p1[1] * 0.25]);
        next.push([p0[0] * 0.25 + p1[0] * 0.75, p0[1] * 0.25 + p1[1] * 0.75]);
      }
      pts = next;
    }
    return pts;
  }

  function renderMarkers() {
    if (!map || !markerLayer) return;
    markerLayer.clearLayers();
    markersById.clear();
    polygonsById.clear();

    const places = getActivePlaces();
    places.forEach((place, i) => {
      const isSelected = selectedPlaceId === place.id;
      const isHovered = hoveredPlaceId === place.id;

      // Render shaded area polygon for neighbourhood entries
      if (Array.isArray(place.areaCoords) && place.areaCoords.length >= 3) {
        const smoothed = smoothPolygon(place.areaCoords, 3);
        const polygon = L.polygon(smoothed, {
          color: place.group.color,
          weight: isSelected ? 3 : isHovered ? 2.4 : 1.8,
          dashArray: isSelected ? "" : "6 5",
          fillColor: place.group.color,
          fillOpacity: isSelected ? 0.26 : isHovered ? 0.22 : 0.13,
          lineJoin: "round",
          smoothFactor: 1.0,
        });

        polygon.on("click", () => selectPlace(place.id));
        polygon.on("mouseover", () => setHoveredPlace(place.id));
        polygon.on("mouseout", () => setHoveredPlace(null));
        polygon.addTo(markerLayer);
        polygonsById.set(place.id, { polygon, color: place.group.color });

        const labelIcon = L.divIcon({
          className: "area-label-wrapper",
          html: `
            <div
              class="area-label-chip ${isSelected ? "selected" : ""} ${isHovered ? "hovered" : ""}"
              style="--area-color: ${place.group.color}"
            >
              ${place.name}
            </div>
          `,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        });

        const labelMarker = L.marker(place.coords, {
          icon: labelIcon,
          zIndexOffset: isSelected ? 1000 : isHovered ? 500 : 200,
        });
        labelMarker.on("click", () => selectPlace(place.id));
        labelMarker.on("mouseover", () => setHoveredPlace(place.id));
        labelMarker.on("mouseout", () => setHoveredPlace(null));
        labelMarker.addTo(markerLayer);
        markersById.set(place.id, labelMarker);
        return;
      }

      const label = activeGroupId === "all" ? place.group.emoji : String(i + 1);
      const icon = L.divIcon({
        className: "pin-wrapper",
        html: `
          <div
            class="custom-pin ${isSelected ? "selected" : ""} ${isHovered ? "hovered" : ""}"
            style="--pin-color: ${place.group.color}"
            data-place-id="${place.id}"
          >
            <span class="custom-pin-label">${label}</span>
          </div>
        `,
        iconSize: [34, 34],
        iconAnchor: [17, 34],
      });

      const marker = L.marker(place.coords, {
        icon,
        zIndexOffset: isSelected ? 1000 : isHovered ? 500 : 100,
      });

      marker.bindTooltip(place.name, {
        direction: "top",
        offset: [0, -34],
        className: "sg-tooltip",
      });

      marker.on("click", () => selectPlace(place.id));
      marker.on("mouseover", () => setHoveredPlace(place.id));
      marker.on("mouseout", () => setHoveredPlace(null));

      marker.addTo(markerLayer);
      markersById.set(place.id, marker);
    });
  }

  function updatePinStates() {
    markersById.forEach((marker, id) => {
      const el = marker.getElement();
      if (!el) return;
      const isSelected = id === selectedPlaceId;
      const isHovered = id === hoveredPlaceId;
      const pin = el.querySelector(".custom-pin");
      if (pin) {
        pin.classList.toggle("selected", isSelected);
        pin.classList.toggle("hovered", isHovered);
      }
      const chip = el.querySelector(".area-label-chip");
      if (chip) {
        chip.classList.toggle("selected", isSelected);
        chip.classList.toggle("hovered", isHovered);
      }
      marker.setZIndexOffset(isSelected ? 1000 : isHovered ? 500 : 100);
    });

    polygonsById.forEach(({ polygon, color }, id) => {
      const isSelected = id === selectedPlaceId;
      const isHovered = id === hoveredPlaceId;
      polygon.setStyle({
        color,
        weight: isSelected ? 3.2 : isHovered ? 2.6 : 2,
        dashArray: isSelected ? "" : "6 5",
        fillOpacity: isSelected ? 0.28 : isHovered ? 0.24 : 0.14,
      });
    });
  }

  function setHoveredPlace(id) {
    hoveredPlaceId = id;
    updatePinStates();
  }

  function flyToActiveGroup(instant = false) {
    if (!map) return;
    const places = getActivePlaces();
    if (!places.length) return;

    const points = [];
    places.forEach((p) => {
      if (Array.isArray(p.areaCoords) && p.areaCoords.length >= 3) {
        p.areaCoords.forEach((c) => points.push(c));
      } else {
        points.push(p.coords);
      }
    });
    if (config.homeBase && activeGroupId === "hawker") {
      points.push(config.homeBase.coords);
    }
    const bounds = L.latLngBounds(points);
    const options = {
      paddingTopLeft: [56, 70],
      paddingBottomRight: [56, 56],
      maxZoom: 14,
      animate: !instant,
      duration: 1.05,
      easeLinearity: 0.22,
    };

    if (places.length === 1) {
      map.flyTo(places[0].coords, 15, { duration: instant ? 0 : 1.0 });
    } else if (instant) {
      map.fitBounds(bounds, options);
    } else {
      map.flyToBounds(bounds, options);
    }
  }

  function selectGroup(groupId, options = {}) {
    activeGroupId = groupId;
    selectedPlaceId = null;
    applyAccentColor();
    renderGroupNav();
    showListView();
    renderMarkers();
    flyToActiveGroup(Boolean(options.instant));
  }

  function selectPlace(placeId) {
    const place = allPlaces.find((p) => p.id === placeId);
    if (!place) return;
    selectedPlaceId = place.id;
    renderDetailView(place);
    updatePinStates();

    if (map) {
      if (Array.isArray(place.areaCoords) && place.areaCoords.length >= 3) {
        map.flyToBounds(L.latLngBounds(place.areaCoords), {
          paddingTopLeft: [64, 72],
          paddingBottomRight: [64, 64],
          maxZoom: 15,
          animate: true,
          duration: 1.0,
          easeLinearity: 0.22,
        });
      } else {
        map.flyTo(place.coords, 16, {
          animate: true,
          duration: 1.05,
          easeLinearity: 0.22,
        });
      }
    }
    writeUrlState();
  }

  function toggleSaved(placeId) {
    const place = allPlaces.find((p) => p.id === placeId);
    if (savedIds.has(placeId)) {
      savedIds.delete(placeId);
      showToast(`Removed ${place ? place.name : "spot"}`);
    } else {
      savedIds.add(placeId);
      showToast(`Saved ${place ? place.name : "spot"} ♥`);
    }
    persistSaved();
    if (selectedPlaceId === placeId && place) {
      renderDetailView(place);
    }
    renderPlacesList();
  }

  function hexToRgba(hex, alpha) {
    const clean = hex.replace("#", "");
    const r = parseInt(clean.substring(0, 2), 16);
    const g = parseInt(clean.substring(2, 4), 16);
    const b = parseInt(clean.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  // Event listeners
  backBtnEl.addEventListener("click", () => {
    showListView();
    flyToActiveGroup(false);
  });

  fitGroupBtnEl.addEventListener("click", () => {
    flyToActiveGroup(false);
  });

  // Boot! Restore exact URL hash state without flying, or play gentle intro once
  applyAccentColor();
  renderGroupNav();
  renderPlacesList();
  renderMarkers();

  if (initialState.placeId) {
    const restoredPlace = allPlaces.find((p) => p.id === initialState.placeId);
    if (restoredPlace) {
      renderDetailView(restoredPlace);
    }
  }

  if (map) {
    map.on("moveend", writeUrlState);
    if (initialState.center && initialState.zoom !== null) {
      map.setView(initialState.center, initialState.zoom, { animate: false });
      suppressUrlWrite = false;
      writeUrlState();
    } else {
      setTimeout(() => {
        suppressUrlWrite = false;
        flyToActiveGroup(false);
      }, 220);
    }
  } else {
    suppressUrlWrite = false;
    writeUrlState();
  }

  // Auto-reload on localhost when data.js changes during live editing
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
    let lastSig = null;
    setInterval(async () => {
      try {
        const res = await fetch("data.js", { method: "HEAD", cache: "no-store" });
        const sig = res.headers.get("last-modified") || res.headers.get("etag") || res.headers.get("content-length");
        if (lastSig && sig && sig !== lastSig) {
          location.reload();
        }
        lastSig = sig;
      } catch {
        // ignore transient network errors
      }
    }, 1500);
  }
})();
