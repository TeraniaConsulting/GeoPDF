/**
 * app.js
 * Main Controller for Terania GeoPDF Field Navigator PWA.
 * Orchestrates GeoPDF parsing, real-time GPS tracking, Leaflet GIS mapping,
 * and high-resolution CAD plan sheet visualization.
 */

class TeraniaGeoApp {
  static MAX_PHOTOS_PER_PIN = 10;

  constructor() {
    // Core Engine Instances
    this.pdfRenderer = new PDFRenderer();
    this.gpsTracker = new GPSTracker();
    this.nav = new NavSmoother();
    this.navState = null;       // latest smoothed { lat, lon, heading, accuracy }
    this._lastHudHeadingAt = 0;
    this._lastAccRadius = null;
    this._mapZooming = false;
    this.wakeLock = null;
    this.fieldTools = new FieldTools(this);
    this.photoStore = new PinPhotoStore();
    this._pendingPhotos = [];
    this._pendingPinLoc = null;
    this._thumbUrls = new Map();
    this._openPinId = null;
    this._planPins = [];
    // GPS info panel is hidden by default; remembered once someone opens it
    this._hudOpen = (() => { try { return localStorage.getItem('terania_geopdf_hud_open') === '1'; } catch (e) { return false; } })();
    this.geoData = null;
    this.geoTransform = null;

    // View States
    this.viewMode = 'map'; // 'map' or 'plan'
    this.currentPosition = null;
    this.followMe = true;
    this.pdfOpacity = 0.85;
    this.pdfBgOpacity = 1;      // white paper of the sheet (map view only)
    this.invertColors = false;

    // Leaflet Instances
    this.leafletMap = null;
    this.pdfOverlay = null;
    this.userMarker = null;
    this.accuracyCircle = null;
    this.headingCone = null;
    this.basemaps = {};
    this.activeBasemap = 'satellite';
    this._basemapFailures = {}; // providers that failed during this session
    this._autoFallbackActive = false;
    this._pendingMapFit = false;
    this.basemapAttribution = {
      satellite: 'Imagery © <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics',
      nsw: 'Imagery © <a href="https://www.spatial.nsw.gov.au/" target="_blank" rel="noopener">State of NSW (Spatial Services, DCS)</a>, CC BY 4.0',
      street: 'Tiles © <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a> — HERE, Garmin, © OpenStreetMap contributors',
      osm: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      grid: 'Offline surveyor grid — no map data'
    };

    // Plan View (Canvas Pan & Zoom) States
    this.planScale = 1.0;
    this.planPanX = 0;
    this.planPanY = 0;
    this.isPanning = false;
    this.panStartX = 0;
    this.panStartY = 0;
    this.pinchDist = null;

    // High-resolution detail rendering (page rendered in scale-1 points)
    this._pageWidthPts = 0;
    this._pageHeightPts = 0;
    this._planDetailCanvas = null;
    this._planDetailTimer = null;
    this._planDetailToken = 0;
    this._planDetailKey = '';

    this.isMeasuring = false;
    this.measureLayer = null;
    this.measurePts = [];
    this._measureSum = null;

    // Site Code State
    this.currentSiteCode = null;
    this._loadQueue = Promise.resolve(); // serialises PDF loads across rapid code switches
    this._loadToken = 0;

    // Initialize UI and Event Handlers
    this._initElements();
    this._setupEventListeners();
    this._initGPS();
    this._checkUrlSiteCode();
  }

  /**
   * Cache DOM Elements
   */
  _initElements() {
    this.el = {
      // Header
      lblActivePlan: document.getElementById('lbl-active-plan'),
      gpsStatusIndicator: document.getElementById('gps-status-indicator'),
      lblGpsStatus: document.getElementById('lbl-gps-status'),
      modeToggleGroup: document.getElementById('mode-toggle-group'),
      btnModeMap: document.getElementById('btn-mode-map'),
      btnModePlan: document.getElementById('btn-mode-plan'),
      btnOpenSiteModal: document.getElementById('btn-open-site-modal'),
      inputPdfFile: document.getElementById('input-pdf-file'),
      btnOpenFile: document.getElementById('btn-open-file'),
      btnToggleDrawer: document.getElementById('btn-toggle-drawer'),
      
      // Viewports
      mapContainer: document.getElementById('map-container'),
      planContainer: document.getElementById('plan-container'),
      planCanvasWrapper: document.getElementById('plan-canvas-wrapper'),
      planCanvas: document.getElementById('plan-canvas'),
      planGpsMarker: document.getElementById('plan-gps-marker'),

      // Welcome Screen, Site Code & Dropzone
      welcomeScreen: document.getElementById('welcome-screen'),
      welcomeDropzone: document.getElementById('welcome-dropzone'),
      formSiteCode: document.getElementById('form-site-code'),
      inputSiteCode: document.getElementById('input-site-code'),
      btnLoadSiteCode: document.getElementById('btn-load-site-code'),
      btnLoadDemo: document.getElementById('btn-load-demo'),

      // Floating Controls & HUD
      mapFloatingControls: document.getElementById('map-floating-controls'),
      btnLocateMe: document.getElementById('btn-locate-me'),
      btnFollowMe: document.getElementById('btn-follow-me'),
      btnFitExtent: document.getElementById('btn-fit-extent'),
      btnToggleLayers: document.getElementById('btn-toggle-layers'),
      btnMeasureTool: document.getElementById('btn-measure-tool'),
      measureBar: document.getElementById('measure-bar'),
      lblMeasureTotal: document.getElementById('lbl-measure-total'),
      lblMeasureSub: document.getElementById('lbl-measure-sub'),
      btnMeasureMyPos: document.getElementById('btn-measure-mypos'),
      btnMeasureUndo: document.getElementById('btn-measure-undo'),
      btnMeasureClear: document.getElementById('btn-measure-clear'),
      btnMeasureDone: document.getElementById('btn-measure-done'),
      planMeasureLayer: document.getElementById('plan-measure-layer'),
      layerCard: document.getElementById('layer-card'),
      sliderOpacity: document.getElementById('slider-opacity'),
      lblOpacityVal: document.getElementById('lbl-opacity-val'),
      sliderBgOpacity: document.getElementById('slider-bg-opacity'),
      lblBgOpacityVal: document.getElementById('lbl-bg-opacity-val'),
      selectBasemap: document.getElementById('select-basemap'),
      mapAttribution: document.getElementById('map-attribution'),
      chkInvertColors: document.getElementById('chk-invert-colors'),

      // Telemetry HUD
      telemetryHud: document.getElementById('telemetry-hud'),
      hudPlanName: document.getElementById('hud-plan-name'),
      hudCrsTag: document.getElementById('hud-crs-tag'),
      lblLatLon: document.getElementById('lbl-latlon'),
      lblGrid: document.getElementById('lbl-grid'),
      lblAccuracy: document.getElementById('lbl-accuracy'),
      lblSpeedBearing: document.getElementById('lbl-speed-bearing'),
      btnHudCopyCoords: document.getElementById('btn-hud-copy-coords'),
      btnHudClose: document.getElementById('btn-hud-close'),
      btnToggleHud: document.getElementById('btn-toggle-hud'),
      btnDropPin: document.getElementById('btn-drop-pin'),
      gpsPill: document.getElementById('btn-gps-pill'),
      planPinsLayer: document.getElementById('plan-pins-layer'),
      btnHudSimulate: document.getElementById('btn-hud-simulate'),
      btnHudInfo: document.getElementById('btn-hud-info'),

      // Proximity Banner
      proximityBanner: document.getElementById('proximity-banner'),
      proximityText: document.getElementById('proximity-text'),

      // Drawer & Modals
      drawerBackdrop: document.getElementById('drawer-backdrop'),
      sideDrawer: document.getElementById('side-drawer'),
      btnCloseDrawer: document.getElementById('btn-close-drawer'),
      waypointsContainer: document.getElementById('waypoints-list-container'),
      btnOpenExport: document.getElementById('btn-open-export'),
      lblPinSummary: document.getElementById('lbl-pin-summary'),

      modalWaypoint: document.getElementById('modal-waypoint'),
      formWaypoint: document.getElementById('form-waypoint'),
      inputWpName: document.getElementById('input-wp-name'),
      selectWpCategory: document.getElementById('select-wp-category'),
      inputWpNotes: document.getElementById('input-wp-notes'),
      btnCancelWaypoint: document.getElementById('btn-cancel-waypoint'),
      lblPinLocation: document.getElementById('lbl-pin-location'),
      wpPhotoStrip: document.getElementById('wp-photo-strip'),
      btnWpTakePhoto: document.getElementById('btn-wp-take-photo'),
      btnWpChoosePhoto: document.getElementById('btn-wp-choose-photo'),
      inputPhotoCamera: document.getElementById('input-photo-camera'),
      inputPhotoGallery: document.getElementById('input-photo-gallery'),

      modalPin: document.getElementById('modal-pin'),
      pinDetailName: document.getElementById('pin-detail-name'),
      pinDetailCat: document.getElementById('pin-detail-cat'),
      pinDetailMeta: document.getElementById('pin-detail-meta'),
      pinDetailPhotos: document.getElementById('pin-detail-photos'),
      btnClosePin: document.getElementById('btn-close-pin'),
      btnPinTakePhoto: document.getElementById('btn-pin-take-photo'),
      btnPinChoosePhoto: document.getElementById('btn-pin-choose-photo'),
      btnPinDelete: document.getElementById('btn-pin-delete'),
      btnPinZoom: document.getElementById('btn-pin-zoom'),

      modalExport: document.getElementById('modal-export'),
      btnCloseExport: document.getElementById('btn-close-export'),
      lblExportSummary: document.getElementById('lbl-export-summary'),
      exportChoices: document.getElementById('export-choices'),
      exportReady: document.getElementById('export-ready'),
      lblExportFile: document.getElementById('lbl-export-file'),
      btnExportShare: document.getElementById('btn-export-share'),
      btnExportDownload: document.getElementById('btn-export-download'),
      btnExportBack: document.getElementById('btn-export-back'),

      photoViewer: document.getElementById('photo-viewer'),
      photoViewerImg: document.getElementById('photo-viewer-img'),
      photoViewerCaption: document.getElementById('photo-viewer-caption'),
      btnPhotoDelete: document.getElementById('btn-photo-delete'),
      btnPhotoClose: document.getElementById('btn-photo-close'),

      modalSiteCode: document.getElementById('modal-site-code'),
      formModalSiteCode: document.getElementById('form-modal-site-code'),
      inputModalSiteCode: document.getElementById('input-modal-site-code'),
      btnCancelSiteModal: document.getElementById('btn-cancel-site-modal'),

      modalInfo: document.getElementById('modal-info'),
      infoContent: document.getElementById('info-content'),
      btnCloseInfo: document.getElementById('btn-close-info'),
      toast: document.getElementById('toast')
    };
  }

  /**
   * Set up DOM Event Listeners
   */
  _setupEventListeners() {
    // File Selection
    this.el.btnOpenFile.addEventListener('click', () => this.el.inputPdfFile.click());
    this.el.inputPdfFile.addEventListener('change', e => {
      const file = e.target.files[0];
      if (file) this.loadFile(file);
    });

    // Welcome Screen Dropzone
    this.el.welcomeDropzone.addEventListener('click', () => this.el.inputPdfFile.click());

    // Site Code Submission (Welcome Screen)
    if (this.el.formSiteCode) {
      this.el.formSiteCode.addEventListener('submit', e => {
        e.preventDefault();
        const code = this.el.inputSiteCode.value;
        if (code) this.loadSiteCode(code);
      });
    }

    // Site Code Modal Dialog
    if (this.el.btnOpenSiteModal) {
      this.el.btnOpenSiteModal.addEventListener('click', () => {
        if (this.el.modalSiteCode) {
          this.el.inputModalSiteCode.value = this.currentSiteCode || '';
          this.el.modalSiteCode.classList.add('active');
          setTimeout(() => this.el.inputModalSiteCode.focus(), 60);
        }
      });
    }

    if (this.el.btnCancelSiteModal) {
      this.el.btnCancelSiteModal.addEventListener('click', () => {
        if (this.el.modalSiteCode) this.el.modalSiteCode.classList.remove('active');
      });
    }

    if (this.el.formModalSiteCode) {
      this.el.formModalSiteCode.addEventListener('submit', e => {
        e.preventDefault();
        const code = this.el.inputModalSiteCode.value;
        if (this.el.modalSiteCode) this.el.modalSiteCode.classList.remove('active');
        if (code) this.loadSiteCode(code);
      });
    }
    
    // Drag and drop handlers
    window.addEventListener('dragover', e => {
      e.preventDefault();
      this.el.welcomeDropzone.classList.add('dragover');
    });
    window.addEventListener('dragleave', () => this.el.welcomeDropzone.classList.remove('dragover'));
    window.addEventListener('drop', e => {
      e.preventDefault();
      this.el.welcomeDropzone.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const file = e.dataTransfer.files[0];
        if (file.name.toLowerCase().endsWith('.pdf')) {
          this.loadFile(file);
        } else {
          this.showToast('Please drop a valid .pdf file');
        }
      }
    });

    // Load Demo GeoPDF Button
    this.el.btnLoadDemo.addEventListener('click', () => this.loadDemoFile());

    // View Mode Switching (Map vs Plan)
    this.el.btnModeMap.addEventListener('click', () => this.switchMode('map'));
    this.el.btnModePlan.addEventListener('click', () => this.switchMode('plan'));

    // Floating Map Buttons
    this.el.btnLocateMe.addEventListener('click', () => this.centerOnUser());
    this.el.btnFollowMe.addEventListener('click', () => this.toggleFollowMe());
    this.el.btnFitExtent.addEventListener('click', () => this.fitToGeoPDFExtent());
    this.el.btnToggleLayers.addEventListener('click', () => this.setLayerCardOpen(!this.el.layerCard.classList.contains('active')));
    document.getElementById('btn-close-layers').addEventListener('click', () => this.setLayerCardOpen(false));
    // Tapping the map or plan also closes the settings card
    ['mapContainer', 'planContainer'].forEach(k => this.el[k].addEventListener('pointerdown', () => {
      if (this.el.layerCard.classList.contains('active')) this.setLayerCardOpen(false);
    }));
    // Close (X) buttons on dialogs
    document.querySelectorAll('.popup-close[data-close]').forEach(b => b.addEventListener('click', () => {
      if (b.dataset.close === 'modal-waypoint') this.closeWaypointModal();
      else document.getElementById(b.dataset.close).classList.remove('active');
    }));

    // Opacity Slider & Basemap Switcher
    this.el.sliderOpacity.addEventListener('input', e => {
      this.pdfOpacity = e.target.value / 100;
      this.el.lblOpacityVal.textContent = `${e.target.value}%`;
      if (this.pdfOverlay) {
        this.pdfOverlay.setOpacity(this.pdfOpacity);
      }
    });

    // White background of the sheet: reprocessing the raster takes a moment on
    // big sheets, so update at most every 120 ms while dragging
    this.el.sliderBgOpacity.addEventListener('input', e => {
      this.pdfBgOpacity = e.target.value / 100;
      this.el.lblBgOpacityVal.textContent = `${e.target.value}%`;
      if (this._bgTimer) return;
      this._bgTimer = setTimeout(() => {
        this._bgTimer = null;
        if (this.pdfOverlay) this.pdfOverlay.setBgOpacity(this.pdfBgOpacity);
      }, 120);
    });
    this.el.sliderBgOpacity.addEventListener('change', () => {
      clearTimeout(this._bgTimer);
      this._bgTimer = null;
      if (this.pdfOverlay) this.pdfOverlay.setBgOpacity(this.pdfBgOpacity);
    });

    this.el.selectBasemap.addEventListener('change', e => {
      this._basemapChosenByUser = true;
      this.setBasemap(e.target.value);
    });

    this.el.chkInvertColors.addEventListener('change', e => {
      this.invertColors = e.target.checked;
      this._applyPdfFilter();
    });

    // Measurement Tool
    this.el.btnMeasureTool.addEventListener('click', () => this.toggleMeasurement());
    this.el.btnMeasureDone.addEventListener('click', () => this.stopMeasurement());
    this.el.btnMeasureUndo.addEventListener('click', () => this.undoMeasurePoint());
    this.el.btnMeasureClear.addEventListener('click', () => this.clearMeasure());
    this.el.btnMeasureMyPos.addEventListener('click', () => this.addMeasureMyLocation());
    document.addEventListener('keydown', e => {
      if (!this.isMeasuring) return;
      if (e.key === 'Escape') this.stopMeasurement();
      else if ((e.key === 'z' && (e.ctrlKey || e.metaKey)) || e.key === 'Backspace') {
        if (!/input|textarea|select/i.test((e.target && e.target.tagName) || '')) { e.preventDefault(); this.undoMeasurePoint(); }
      }
    });

    // HUD Actions
    this.el.btnHudCopyCoords.addEventListener('click', () => this.copyCoordinates());
    this.el.btnHudClose.addEventListener('click', () => this.setHudOpen(false));
    this.el.btnToggleHud.addEventListener('click', () => this.toggleHud());
    if (this.el.gpsPill) {
      this.el.gpsPill.style.cursor = 'pointer';
      this.el.gpsPill.addEventListener('click', () => this.toggleHud());
    }

    // Drop Pin + photos
    this.el.btnDropPin.addEventListener('click', () => this.openAddWaypointModal());
    this.el.btnWpTakePhoto.addEventListener('click', () => this.pickPhoto('new', 'camera'));
    this.el.btnWpChoosePhoto.addEventListener('click', () => this.pickPhoto('new', 'gallery'));
    this.el.btnPinTakePhoto.addEventListener('click', () => this._openPinId && this.pickPhoto(this._openPinId, 'camera'));
    this.el.btnPinChoosePhoto.addEventListener('click', () => this._openPinId && this.pickPhoto(this._openPinId, 'gallery'));
    this.el.inputPhotoCamera.addEventListener('change', e => this.handlePhotoFiles(e.target.files));
    this.el.inputPhotoGallery.addEventListener('change', e => this.handlePhotoFiles(e.target.files));

    // Pin details
    this.el.btnClosePin.addEventListener('click', () => this.closePinDetails());
    this.el.btnPinDelete.addEventListener('click', () => this._openPinId && this.deleteWaypoint(this._openPinId));
    this.el.btnPinZoom.addEventListener('click', () => this._openPinId && this.panToWaypoint(this._openPinId));
    this.el.modalPin.addEventListener('click', e => { if (e.target === this.el.modalPin) this.closePinDetails(); });

    // Photo viewer
    this.el.btnPhotoClose.addEventListener('click', () => this.closePhotoViewer());
    this.el.btnPhotoDelete.addEventListener('click', () => this.deleteViewerPhoto());
    this.el.photoViewerImg.addEventListener('click', () => this.closePhotoViewer());

    // Export
    this.el.btnOpenExport.addEventListener('click', () => this.openExportModal());
    document.getElementById('btn-drawer-export').addEventListener('click', () => this.openExportModal());
    this.el.btnCloseExport.addEventListener('click', () => this.el.modalExport.classList.remove('active'));
    this.el.modalExport.addEventListener('click', e => { if (e.target === this.el.modalExport) this.el.modalExport.classList.remove('active'); });
    this.el.exportChoices.querySelectorAll('.export-option').forEach(b => {
      b.addEventListener('click', () => this.buildExport(b.dataset.format));
    });
    this.el.btnExportShare.addEventListener('click', () => this.shareExport());
    this.el.btnExportDownload.addEventListener('click', () => this.downloadExport());
    this.el.btnExportBack.addEventListener('click', () => this.openExportModal());
    this.el.btnHudSimulate.addEventListener('click', () => this.toggleSimulation());
    this.el.btnHudInfo.addEventListener('click', () => this.openInfoModal());

    // Drawer Controls
    this.el.btnToggleDrawer.addEventListener('click', () => this.openDrawer());
    this.el.btnCloseDrawer.addEventListener('click', () => this.closeDrawer());
    this.el.drawerBackdrop.addEventListener('click', () => this.closeDrawer());

    // Waypoint Modal
    this.el.formWaypoint.addEventListener('submit', () => this.saveWaypoint());
    this.el.btnCancelWaypoint.addEventListener('click', () => this.closeWaypointModal());

    // Info Modal
    this.el.btnCloseInfo.addEventListener('click', () => this.el.modalInfo.classList.remove('active'));

    // Plan View Touch & Mouse Pan/Zoom
    this._setupPlanInteractions();

    // Keep the map and high-resolution PDF crops in sync on orientation
    // changes / window resizes.
    window.addEventListener('resize', () => {
      if (this.leafletMap) this.leafletMap.invalidateSize();
      this._schedulePlanDetailRender();
      this._updateHudOffset();
    });

    // Retry tile providers when connectivity returns.
    window.addEventListener('online', () => {
      this._basemapFailures = {};
      if (this._autoFallbackActive && this.activeBasemap === 'grid') {
        this._autoFallbackActive = false;
        this.setBasemap('street');
        this.showToast('Network restored — street map reloaded');
      }
    });
  }

  /**
   * Initialize GPS and Orientation Handlers
   */
  _initGPS() {
    this.gpsTracker.onStatusChange((status, msg) => {
      this.el.lblGpsStatus.textContent = msg;
      this.el.gpsStatusIndicator.className = `gps-indicator ${status}`;
    });

    this.gpsTracker.onLocation(pos => {
      this.currentPosition = pos;
      this.nav.pushFix(pos);
      this.updateLocationDisplay(pos);
    });

    this.gpsTracker.onHeading(heading => {
      // Phone compasses report magnetic north. Convert to true north so the
      // arrow agrees with the plan and with the GPS course. (The simulated
      // walk already produces true-north headings.)
      let trueHeading = heading;
      if (!this.gpsTracker.isSimulating && this.currentPosition && window.MagneticDeclination) {
        trueHeading = heading + MagneticDeclination.get(this.currentPosition.lat, this.currentPosition.lon);
      }
      this.nav.pushCompass(((trueHeading % 360) + 360) % 360);
    });

    // Every animation frame: draw the smoothed arrow
    this.nav.onFrame(state => this.renderNavFrame(state));

    // iOS only gives compass data after a permission prompt, and the prompt
    // must come from a tap. Ask on the first tap anywhere in the app.
    if (this.gpsTracker.needsOrientationPermission) {
      const askCompass = () => {
        this.gpsTracker.requestOrientationPermission().then(ok => {
          if (!ok) this.showToast('Compass access was not allowed. Heading will come from GPS while moving.');
        });
        document.removeEventListener('click', askCompass, true);
      };
      document.addEventListener('click', askCompass, true);
    }

    // Older browsers without CSS overflow:clip: undo any sideways scroll of the viewport
    const mv = document.querySelector('.main-viewport');
    if (mv) mv.addEventListener('scroll', () => { if (mv.scrollLeft || mv.scrollTop) { mv.scrollLeft = 0; mv.scrollTop = 0; } });

    // Keep the screen awake while navigating
    this._requestWakeLock();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this._requestWakeLock();
    });

    this.gpsTracker.onError((msg, err) => {
      // Phones report brief timeouts/dropouts all the time while tracking.
      // Only bother the operator if location is denied or we've had no fix for a while.
      const lastFix = this.currentPosition ? this.currentPosition.timestamp : 0;
      const denied = err && err.code === 1;
      if (denied || Date.now() - lastFix > 20000) this.showToast(msg);
    });

    // Start tracking
    this.gpsTracker.start();
  }

  /**
   * Build a set of plausible URLs for a site code. Handles case variants
   * and stray spaces so a case-sensitive host still resolves, without
   * ever listing the contents of the sites/ folder.
   */
  _siteCodeCandidates(cleanCode) {
    const cands = [];
    const seen = new Set();
    const add = c => {
      if (!c || seen.has(c)) return;
      seen.add(c);
      cands.push(`./sites/${encodeURIComponent(c)}.pdf`);
    };

    add(cleanCode);                              // lowercase base (as cleaned)
    add(cleanCode.replace(/\s+/g, ''));          // strip spaces
    add(cleanCode.replace(/[-\s_]+/g, ''));      // strip separators
    add(cleanCode.toUpperCase());
    add(cleanCode[0].toUpperCase() + cleanCode.slice(1)); // Capitalized
    return cands;
  }

  /**
   * Load GeoPDF by Site Code (e.g. "brownsck" -> "sites/brownsck.pdf").
   *
   * The code is never listed or guessed: only the exact code that was
   * entered resolves to a plan, so clients cannot discover plans that
   * weren't shared with them.
   * @param {string} rawCode
   */
  async loadSiteCode(rawCode) {
    if (!rawCode) return;
    const cleanCode = rawCode.trim().toLowerCase().replace(/\.pdf$/i, '');
    if (!cleanCode) {
      this.showToast('Please enter a valid site code.');
      return;
    }

    this.showToast(`Loading site plan "${cleanCode}"...`);

    let resp = null;
    let networkIssue = false;

    // Only the entered code is attempted (several case/spelling variants
    // of that single code, never a directory listing).
    for (const url of this._siteCodeCandidates(cleanCode)) {
      try {
        const testResp = await fetch(url, { cache: 'no-store' });
        if (testResp.ok) {
          resp = testResp;
          break;
        }
      } catch (e) {
        // fetch threw: connection error, CORS, or file:// (opened locally)
        networkIssue = true;
      }
    }

    if (!resp) {
      // Demo aliases are intentionally public sample content.
      if (cleanCode === 'demo' || cleanCode === 'lismore' || cleanCode === 'testdcdb') {
        return this.loadDemoFile();
      }

      if (networkIssue) {
        this.showToast('Cannot reach the plan server. If opened as a local file, serve this folder (e.g. python -m http.server) or use the hosted link, then try again.');
        return;
      }

      // Deliberately generic - never reveal which other site codes exist.
      this.showToast(`Site code "${cleanCode}" not found or not shared with you. Please check the code and try again.`);
      return;
    }

    try {
      const buffer = await resp.arrayBuffer();
      const filename = `${cleanCode}.pdf`;
      this.currentSiteCode = cleanCode;

      // Update input fields
      if (this.el.inputSiteCode) this.el.inputSiteCode.value = cleanCode;
      if (this.el.inputModalSiteCode) this.el.inputModalSiteCode.value = cleanCode;

      // Sync URL parameter so the link is shareable
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('site', cleanCode);
        window.history.replaceState({}, '', url.pathname + url.search);
      } catch (e) {
        // URL replaceState failure is non-fatal
      }

      await this.processPdfBuffer(buffer, filename);
    } catch (err) {
      console.error('Error loading site code:', err);
      this.showToast(`Failed to load site "${cleanCode}": ${err.message}`);
    }
  }

  /**
   * Check URL parameters or hash for automatic site code loading (?site=brownsck or #brownsck)
   */
  _checkUrlSiteCode() {
    try {
      const params = new URLSearchParams(window.location.search);
      const siteParam = params.get('site') || params.get('code') || params.get('plan');
      const hashParam = window.location.hash ? window.location.hash.replace(/^#/, '').trim() : '';
      const targetCode = siteParam || hashParam;

      if (targetCode) {
        // Run after initial browser microtasks
        setTimeout(() => this.loadSiteCode(targetCode), 100);
      }
    } catch (e) {
      console.warn('Could not parse URL site parameters:', e);
    }
  }

  /**
   * Load GeoPDF from File Object
   */
  async loadFile(file) {
    this.showToast(`Loading ${file.name}...`);
    try {
      const buffer = await file.arrayBuffer();
      await this.processPdfBuffer(buffer, file.name);
    } catch (err) {
      console.error('Error opening PDF:', err);
      this.showToast('Failed to load PDF file: ' + err.message);
    }
  }

  /**
   * Load Built-in Demo GeoPDF
   */
  async loadDemoFile() {
    this.showToast('Loading Lismore DCDB GeoPDF...');
    try {
      const resp = await fetch('./sample/testdcdb_MGA56.pdf');
      if (!resp.ok) throw new Error('Demo file not found');
      const buffer = await resp.arrayBuffer();
      await this.processPdfBuffer(buffer, 'Lismore_DCDB_MGA56.pdf');
    } catch (err) {
      console.error('Error loading demo PDF:', err);
      this.showToast('Failed to load demo file: ' + err.message);
    }
  }

  /**
   * Process PDF ArrayBuffer: Parse Geo, Render Page, Set Up Map & Plan
   *
   * Loads are serialised through a queue so rapid code switches or repeated
   * clicks can never fight over the shared PDF.js renderer (which would hang
   * the page). Stale loads are discarded via a generation token.
   */
  processPdfBuffer(buffer, filename) {
    const token = ++this._loadToken;
    const run = () => this._processPdfBufferNow(buffer, filename, token);
    const result = this._loadQueue.then(run, run);
    this._loadQueue = result.catch(() => {});
    return result;
  }

  async _processPdfBufferNow(buffer, filename, token) {
    // 1. Parse Geospatial Metadata
    const geoData = await GeoPDFParser.parse(buffer);

    // A newer load started while we were parsing - discard this one.
    if (token !== this._loadToken) return;

    if (!geoData.isGeoreferenced) {
      this.showToast('Notice: This PDF does not contain embedded geospatial tags.');
      return;
    }

    this.geoData = geoData;

    // 2. Initialize Coordinate Transformation Engine
    this.geoTransform = new GeoTransform(this.geoData);

    // 3. Render Page 1 to High-DPI Canvas
    await this.pdfRenderer.loadDocument(buffer);
    const renderRes = await this.pdfRenderer.renderPage(1, 2.0);

    if (token !== this._loadToken) return; // superseded while rendering

    // Page size in scale-1 canvas points, shared by both views.
    const baseScale = this.pdfRenderer.scale || 2.0;
    this._pageWidthPts = renderRes.width / baseScale;
    this._pageHeightPts = renderRes.height / baseScale;

    // 4. Update UI Header and Labels
    this.el.lblActivePlan.textContent = filename;
    this.el.hudPlanName.textContent = this.geoData.name || filename;
    this.el.hudCrsTag.textContent = this.geoTransform.crsName;
    this.el.welcomeScreen.style.display = 'none';
    this.el.modeToggleGroup.style.display = 'flex';
    this.el.mapFloatingControls.style.display = 'flex';
    this.el.btnDropPin.style.display = 'flex';
    this._applyHudState();

    // 5. Initialize or Update Leaflet Map
    this._initLeafletMap(renderRes);

    // 6. Initialize Plan Sheet Canvas View
    this._initPlanSheet(renderRes.canvas);
    this.renderPlanPins();

    this.showToast(`GeoPDF loaded: ${this.geoTransform.crsName}`);

    // If we have an existing GPS fix, immediately update
    if (this.currentPosition) {
      this.updateLocationDisplay(this.currentPosition);
    }
  }

  /**
   * Initialize Leaflet GIS Map
   * @param {{dataUrl: string, width: number, height: number}} renderRes
   */
  _initLeafletMap(renderRes) {
    const bounds = this.geoData.boundsLatLng;
    const center = [bounds.centerLat, bounds.centerLon];

    if (!this.leafletMap) {
      this.leafletMap = L.map('map-container', {
        center: center,
        zoom: 16,
        zoomControl: false,
        attributionControl: false,
        maxZoom: 24
      });

      // Basemap Tile Layers. maxNativeZoom keeps tile requests within what
      // each provider actually serves; above it Leaflet upscales the tiles
      // while the GeoPDF overlay is re-rendered sharply by PDF.js.
      const tileOptions = { maxNativeZoom: 19, maxZoom: 24 };

      // Aerial layers over-zoom the best tile available when you zoom past
      // the imagery's real resolution (see tile-fallback.js). blankTile=false
      // makes Esri answer 404 instead of a "Map data not yet available" tile.
      this.basemaps.satellite = L.tileLayer.fallback(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false',
        { maxNativeZoom: 20, maxZoom: 24 }
      );

      // NSW Government aerial imagery (Spatial Services, CC BY): much sharper
      // than Esri in NSW, down to ~7-15 cm in towns. Picked automatically for
      // plans in NSW (see _preferBestAerial).
      this.basemaps.nsw = L.tileLayer.fallback(
        'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/{z}/{y}/{x}',
        { maxNativeZoom: 21, maxZoom: 24 }
      );

      // No-key street map fallback. Works in regions/networks where
      // openstreetmap.org is blocked or unreachable.
      this.basemaps.street = L.tileLayer.fallback(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}?blankTile=false',
        tileOptions
      );

      // Canonical OSM tile endpoint (the a/b/c subdomains are deprecated).
      this.basemaps.osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        ...tileOptions,
        attribution: '© OpenStreetMap contributors'
      });


      this.basemaps.grid = L.gridLayer({ maxZoom: 24 }); // Offline blank grid

      // Detect a provider that is completely unreachable (offline, DNS block,
      // tile-policy block) and fall back automatically instead of leaving the
      // map blank.
      Object.keys(this.basemaps).forEach(name => this._watchBasemapHealth(name));

      this.basemaps[this.activeBasemap].addTo(this.leafletMap);
      this._updateAttribution();

      // Tap on map for coordinate inspector
      this.leafletMap.on('click', e => this.handleMapClick(e.latlng));

      // Dragging the map means "let me look around": stop following, like a nav app.
      this.leafletMap.on('dragstart', () => this.setFollowMe(false));
      this.leafletMap.on('zoomstart', () => { this._mapZooming = true; });
      this.leafletMap.on('zoomend', () => { this._mapZooming = false; });
      this._applyFollowZoomMode();
    }

    // Set or replace GeoPDF Image Overlay
    if (this.pdfOverlay) {
      this.leafletMap.removeLayer(this.pdfOverlay);
      this.pdfOverlay = null;
    }

    // Place the page through the GeoPDF affine transform instead of stretching
    // it across an axis-aligned lat/lon box.  The bbox approach ignores page
    // margins/title blocks and grid convergence, which distorts X/Y scale.
    this.pdfOverlay = new GeoPDFOverlay(renderRes.dataUrl, this.geoTransform, {
      renderScale: this.pdfRenderer.scale || 2.0,
      width: renderRes.width,
      height: renderRes.height,
      pageWidth: this._pageWidthPts,
      pageHeight: this._pageHeightPts,
      opacity: this.pdfOpacity,
      bgOpacity: this.pdfBgOpacity,
      sourceCanvas: renderRes.canvas,
      filter: this._pdfFilterStyle(),
      fetchCrop: (rect, scale) => this._renderPdfCrop(rect, scale)
    }).addTo(this.leafletMap);

    this.pdfOverlay.setFilter(this._pdfFilterStyle());

    // Fit the map to the georeferenced viewport (the sheet itself keeps its
    // real-world page size, including any margins/title block).
    const imageBounds = [
      [bounds.south, bounds.west],
      [bounds.north, bounds.east]
    ];

    // fitBounds against a hidden (zero-size) map would clamp to maxZoom, so
    // defer it until Map View is actually visible.
    if (this.el.mapContainer.clientWidth && this.el.mapContainer.clientHeight) {
      this._pendingMapFit = false;
      this.leafletMap.fitBounds(imageBounds, { padding: [40, 40] });
    } else {
      this._pendingMapFit = true;
    }

    // Create GPS location marker on map (navigation arrow, see renderNavFrame)
    if (!this.userMarker) {
      const userIcon = L.divIcon({
        className: 'user-gps-div-icon',
        html: TeraniaGeoApp.navArrowHtml('leaflet-nav-arrow'),
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });

      this.accuracyCircle = L.circle(center, {
        radius: 10,
        color: '#007aff',
        fillColor: '#007aff',
        fillOpacity: 0.12,
        weight: 1,
        opacity: 0.4,
        interactive: false
      });
      this.userMarker = L.marker(center, { icon: userIcon, zIndexOffset: 1000, interactive: false, keyboard: false });
      this.leafletNavArrow = null; // looked up lazily once Leaflet has created the icon
      if (this.navState && this.navState.lat !== null) {
        this.accuracyCircle.setLatLng([this.navState.lat, this.navState.lon]).addTo(this.leafletMap);
        this.userMarker.setLatLng([this.navState.lat, this.navState.lon]).addTo(this.leafletMap);
      }
    }

    this.renderWaypointsOnMap();
    this._preferBestAerial();
  }

  /**
   * Use NSW Government aerial imagery when the plan is in NSW and the
   * service has a detailed tile there; otherwise stay on Esri imagery.
   * Only switches from the default aerial, never over a choice you made.
   */
  async _preferBestAerial() {
    if (this._basemapChosenByUser || !this.geoData || !this.basemaps.nsw) return;
    if (this.activeBasemap !== 'satellite' && this.activeBasemap !== 'nsw') return;
    const b = this.geoData.boundsLatLng;
    const lat = b.centerLat, lon = b.centerLon;
    // Rough NSW / ACT box first, so plans elsewhere don't make a request
    const inBox = lat < -28.0 && lat > -37.6 && lon > 140.9 && lon < 153.7;
    let ok = false;
    if (inBox) {
      const z = 19, n = 1 << z;
      const x = Math.floor((lon + 180) / 360 * n);
      const r = lat * Math.PI / 180;
      const y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n);
      try {
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const t = setTimeout(() => ctl && ctl.abort(), 6000);
        const res = await fetch(`https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/${z}/${y}/${x}`,
          { mode: 'cors', signal: ctl ? ctl.signal : undefined });
        clearTimeout(t);
        ok = res.ok && /image/.test(res.headers.get('content-type') || '');
      } catch (e) {
        ok = false;
      }
    }
    if (this._basemapChosenByUser) return;
    if (ok && this.activeBasemap === 'satellite') {
      this.setBasemap('nsw', { auto: true });
    } else if (!ok && this.activeBasemap === 'nsw') {
      this.setBasemap('satellite', { auto: true });
    }
  }

  /**
   * CSS filter used for the PDF raster (night mode)
   */
  _pdfFilterStyle() {
    return this.invertColors ? 'invert(1) hue-rotate(180deg) brightness(1.1) contrast(1.2)' : 'none';
  }

  /**
   * Apply the current PDF filter to every PDF raster surface.
   */
  _applyPdfFilter() {
    const filter = this._pdfFilterStyle();
    if (this.pdfOverlay) this.pdfOverlay.setFilter(filter);
    this.el.planCanvas.style.filter = filter;
    if (this._planDetailCanvas) this._planDetailCanvas.style.filter = filter;
  }

  /**
   * Render a page crop for the map overlay's high-resolution detail layer.
   * @param {{x:number,y:number,width:number,height:number}} rect
   * @param {number} scale
   * @returns {Promise<HTMLCanvasElement>}
   */
  _renderPdfCrop(rect, scale) {
    return this.pdfRenderer.renderRegion(rect.x, rect.y, rect.width, rect.height, scale);
  }

  /**
   * Human-readable name for a basemap provider.
   */
  _basemapLabel(name) {
    return {
      satellite: 'Esri Satellite',
      nsw: 'NSW Aerial',
      street: 'Esri Street Map',
      osm: 'OpenStreetMap',
      grid: 'Surveyor Grid'
    }[name] || name;
  }

  /**
   * Show the correct provider attribution. Leaflet's built-in attribution
   * control is disabled so the credit can sit in the top-left, clear of the
   * telemetry HUD.
   */
  _updateAttribution() {
    const el = this.el.mapAttribution;
    if (!el) return;
    const html = this.basemapAttribution[this.activeBasemap] || '';
    el.innerHTML = html;
    el.style.display = html && this.viewMode === 'map' ? 'block' : 'none';
  }

  /**
   * Watch a tile layer for a total failure (no tiles loaded at all) and
   * trigger the fallback chain. A couple of missing edge tiles are ignored.
   */
  _watchBasemapHealth(name) {
    const layer = this.basemaps[name];
    if (!layer || name === 'grid' || layer._teraniaHealthWatch) return;
    layer._teraniaHealthWatch = true;

    let loaded = 0;
    let errors = 0;
    let timer = null;

    layer.on('add', () => {
      loaded = 0;
      errors = 0;
      clearTimeout(timer);
      timer = null;
    });

    // Reset per tile batch so a provider that goes offline mid-session is
    // still detected (rather than relying on tiles loaded earlier).
    layer.on('loading', () => {
      loaded = 0;
      errors = 0;
      clearTimeout(timer);
      timer = null;
    });

    layer.on('tileload', () => {
      loaded++;
    });

    layer.on('tileerror', () => {
      errors++;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (this.activeBasemap !== name) return;
        if (loaded === 0 && errors >= 2) {
          this._handleBasemapFailure(name);
        }
      }, 2500);
    });

    layer.on('remove', () => {
      clearTimeout(timer);
      timer = null;
    });
  }

  /**
   * Switch to the next working provider, or the offline grid if every
   * provider is unreachable.
   */
  _handleBasemapFailure(name) {
    if (this._basemapFailures[name] || this.activeBasemap !== name) return;
    this._basemapFailures[name] = true;

    const fallbackOrder = {
      satellite: ['street', 'osm'],
      nsw: ['satellite', 'street'],
      street: ['osm', 'satellite'],
      osm: ['street', 'satellite'],
    };

    const next = (fallbackOrder[name] || []).find(candidate =>
      this.basemaps[candidate] && !this._basemapFailures[candidate]
    );

    if (next) {
      this.setBasemap(next, { auto: true });
      this.showToast(`${this._basemapLabel(name)} tiles unavailable — switched to ${this._basemapLabel(next)}`);
    } else {
      this.setBasemap('grid', { auto: true });
      this._autoFallbackActive = true;
      this.showToast('Map tile servers unreachable — switched to offline survey grid');
    }
  }

  /**
   * Set Basemap Style
   * @param {string} name
   * @param {{auto?: boolean}} [opts]
   */
  setBasemap(name, opts = {}) {
    if (!this.basemaps[name] && this.basemaps.satellite) name = 'satellite';
    if (!this.leafletMap || !this.basemaps[name]) return;

    // A manual selection is also a retry, so clear any earlier failure.
    if (!opts.auto) {
      delete this._basemapFailures[name];
      this._autoFallbackActive = false;
    }

    if (this.basemaps[this.activeBasemap]) {
      this.leafletMap.removeLayer(this.basemaps[this.activeBasemap]);
    }
    this.activeBasemap = name;
    this.basemaps[name].addTo(this.leafletMap);

    if (this.el.selectBasemap && this.el.selectBasemap.value !== name) {
      this.el.selectBasemap.value = name;
    }
    this._updateAttribution();

    // Re-bring PDF overlay to front
    if (this.pdfOverlay) {
      this.pdfOverlay.bringToFront();
    }
  }

  /**
   * Initialize Plan Sheet Canvas
   */
  _initPlanSheet(renderedCanvas) {
    const target = this.el.planCanvas;
    target.width = renderedCanvas.width;
    target.height = renderedCanvas.height;
    const ctx = target.getContext('2d');
    ctx.drawImage(renderedCanvas, 0, 0);
    target.style.filter = this._pdfFilterStyle();

    // Detail layer: a screen-resolution crop of the visible sheet region,
    // drawn on top of the 2x base canvas when zoomed in.
    this._planDetailToken++;
    this._planDetailKey = '';
    clearTimeout(this._planDetailTimer);

    if (!this._planDetailCanvas) {
      const detail = document.createElement('canvas');
      detail.id = 'plan-detail-canvas';
      detail.style.position = 'absolute';
      detail.style.left = '0';
      detail.style.top = '0';
      detail.style.display = 'none';
      detail.style.pointerEvents = 'none';
      detail.style.zIndex = '5';
      detail.style.filter = this._pdfFilterStyle();
      this.el.planCanvasWrapper.appendChild(detail);
      this._planDetailCanvas = detail;
    } else {
      this._planDetailCanvas.width = 0;
      this._planDetailCanvas.height = 0;
      this._planDetailCanvas.style.display = 'none';
      this._planDetailCanvas.style.filter = this._pdfFilterStyle();
    }

    // Reset pan and zoom to fit screen
    this.fitPlanToScreen();
  }

  /**
   * Reset Plan View transform to fit screen
   */
  fitPlanToScreen() {
    const container = this.el.planContainer;
    const canvas = this.el.planCanvas;
    if (!canvas.width || !container.clientWidth) return;

    const scaleX = (container.clientWidth * 0.92) / canvas.width;
    const scaleY = (container.clientHeight * 0.92) / canvas.height;
    this.planScale = Math.min(scaleX, scaleY);

    this.planPanX = (container.clientWidth - canvas.width * this.planScale) / 2;
    this.planPanY = (container.clientHeight - canvas.height * this.planScale) / 2;

    this._updatePlanTransform();
  }

  /**
   * Update Plan Canvas CSS Transform
   */
  _updatePlanTransform() {
    this.el.planCanvasWrapper.style.transform = `translate3d(${this.planPanX}px, ${this.planPanY}px, 0) scale(${this.planScale})`;
    this._positionPlanPins();
    if (this._measureSum && this._measureSum.pts.length) this._renderPlanMeasure();
    this._schedulePlanDetailRender();
  }

  /**
   * Debounced re-render of the crisp Plan View detail crop. The base canvas
   * stays visible (slightly soft) while the new crop is prepared.
   */
  _schedulePlanDetailRender() {
    if (!this.pdfRenderer.pdfDoc || !this._planDetailCanvas) return;
    // Follow Me moves the view every frame, which would keep pushing a plain
    // debounce back forever. Let a pending render go ahead after 600 ms.
    const now = performance.now();
    if (this._planDetailTimer && now - this._planDetailFirstAt > 600) return;
    if (!this._planDetailTimer) this._planDetailFirstAt = now;
    clearTimeout(this._planDetailTimer);
    this._planDetailTimer = setTimeout(() => {
      this._planDetailTimer = null;
      this._renderPlanDetail();
    }, 180);
  }

  /**
   * Render the visible part of the sheet at the screen's native pixel
   * density and place it over the base canvas in wrapper coordinates.
   */
  async _renderPlanDetail() {
    if (!this.pdfRenderer.pdfDoc || !this.geoData) return;

    const detail = this._planDetailCanvas;
    const base = this.el.planCanvas;
    const container = this.el.planContainer;
    if (!detail || !base.width || !container.clientWidth) return;

    const baseScale = this.pdfRenderer.scale || 2.0;
    const dpr = window.devicePixelRatio || 1;
    const devicePxPerPt = this.planScale * baseScale * dpr;

    // At fit / low zoom the 2x base canvas already has enough pixels.
    if (devicePxPerPt <= baseScale * 1.05) {
      detail.style.display = 'none';
      return;
    }

    // Visible rectangle in base-canvas pixels -> page points.
    let x0 = -this.planPanX / this.planScale / baseScale;
    let y0 = -this.planPanY / this.planScale / baseScale;
    let x1 = (container.clientWidth - this.planPanX) / this.planScale / baseScale;
    let y1 = (container.clientHeight - this.planPanY) / this.planScale / baseScale;

    // Pad so a short pan stays sharp while the debounce settles.
    const padX = (x1 - x0) * 0.12;
    const padY = (y1 - y0) * 0.12;
    x0 -= padX;
    x1 += padX;
    y0 -= padY;
    y1 += padY;

    x0 = Math.max(0, x0);
    y0 = Math.max(0, y0);
    x1 = Math.min(this._pageWidthPts, x1);
    y1 = Math.min(this._pageHeightPts, y1);

    const width = x1 - x0;
    const height = y1 - y0;
    if (width <= 0.25 || height <= 0.25) {
      detail.style.display = 'none';
      return;
    }

    let scale = devicePxPerPt;

    // Keep the crop canvas within sensible browser limits.
    const area = width * height;
    const maxPixels = 10000000;
    if (area * scale * scale > maxPixels) {
      scale = Math.sqrt(maxPixels / area);
    }
    scale = Math.min(scale, 8192 / width, 8192 / height);
    if (!isFinite(scale) || scale <= 0) return;

    const key = [
      x0.toFixed(2), y0.toFixed(2),
      width.toFixed(2), height.toFixed(2),
      scale.toFixed(2)
    ].join('|');
    if (key === this._planDetailKey) return;

    const token = ++this._planDetailToken;
    this._planDetailKey = key;

    try {
      const canvas = await this.pdfRenderer.renderRegion(x0, y0, width, height, scale);
      if (token !== this._planDetailToken || !this._planDetailCanvas) return;

      detail.width = canvas.width;
      detail.height = canvas.height;
      detail.getContext('2d').drawImage(canvas, 0, 0);

      // CSS size is in base-canvas (wrapper) pixels, not page points.
      detail.style.left = `${x0 * baseScale}px`;
      detail.style.top = `${y0 * baseScale}px`;
      detail.style.width = `${width * baseScale}px`;
      detail.style.height = `${height * baseScale}px`;
      detail.style.display = 'block';
      detail.style.filter = this._pdfFilterStyle();
    } catch (err) {
      console.warn('Plan detail render failed:', err);
    }
  }

  /**
   * Set up Plan Sheet Canvas Touch & Mouse Gestures
   */
  _setupPlanInteractions() {
    const container = this.el.planContainer;

    // Mouse Pan
    container.addEventListener('mousedown', e => {
      this.isPanning = true;
      this._panMoved = false;
      this.panStartX = e.clientX - this.planPanX;
      this.panStartY = e.clientY - this.planPanY;
    });

    window.addEventListener('mousemove', e => {
      if (!this.isPanning) return;
      if (!this._panMoved) { this._panMoved = true; this.setFollowMe(false); }
      this.planPanX = e.clientX - this.panStartX;
      this.planPanY = e.clientY - this.panStartY;
      this._updatePlanTransform();
    });

    window.addEventListener('mouseup', () => {
      this.isPanning = false;
    });

    // Mouse Wheel Zoom
    container.addEventListener('wheel', e => {
      e.preventDefault();
      const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
      const rect = container.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      const newScale = Math.max(0.05, Math.min(20.0, this.planScale * zoomFactor));

      this.planPanX = mouseX - (mouseX - this.planPanX) * (newScale / this.planScale);
      this.planPanY = mouseY - (mouseY - this.planPanY) * (newScale / this.planScale);
      this.planScale = newScale;

      this._updatePlanTransform();
    }, { passive: false });

    // Touch Pinch-to-Zoom & Pan
    container.addEventListener('touchstart', e => {
      if (e.touches.length === 1) {
        this.isPanning = true;
        this._panMoved = false;
        this.panStartX = e.touches[0].clientX - this.planPanX;
        this.panStartY = e.touches[0].clientY - this.planPanY;
      } else if (e.touches.length === 2) {
        this.isPanning = false;
        this.pinchDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
      }
    });

    container.addEventListener('touchmove', e => {
      if (e.touches.length === 1 && this.isPanning) {
        if (!this._panMoved) { this._panMoved = true; this.setFollowMe(false); }
        this.planPanX = e.touches[0].clientX - this.panStartX;
        this.planPanY = e.touches[0].clientY - this.panStartY;
        this._updatePlanTransform();
      } else if (e.touches.length === 2 && this.pinchDist) {
        const newDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const factor = newDist / this.pinchDist;
        const newScale = Math.max(0.05, Math.min(20.0, this.planScale * factor));
        // Zoom around the point between the two fingers (when following, the
        // arrow stays centred instead because renderNavFrame recentres)
        const rect = container.getBoundingClientRect();
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
        this.planPanX = midX - (midX - this.planPanX) * (newScale / this.planScale);
        this.planPanY = midY - (midY - this.planPanY) * (newScale / this.planScale);
        this.planScale = newScale;
        this.pinchDist = newDist;
        this._updatePlanTransform();
      }
    });

    container.addEventListener('touchend', () => {
      this.isPanning = false;
      this.pinchDist = null;
    });

    // Tap on Plan to inspect coordinates
    container.addEventListener('click', e => {
      if (this.isPanning || this._panMoved) return;
      const rect = this.el.planCanvas.getBoundingClientRect();
      const canvasX = (e.clientX - rect.left) / this.planScale;
      const canvasY = (e.clientY - rect.top) / this.planScale;

      if (this.geoTransform) {
        // Since canvas was rendered at scale 2.0x, convert to unscaled PDF canvas points
        const renderScale = this.pdfRenderer.scale || 2.0;
        const ptX = canvasX / renderScale;
        const ptY = canvasY / renderScale;

        const gps = this.geoTransform.canvasToGps(ptX, ptY);
        if (gps) {
          this.handleMapClick(L.latLng(gps.lat, gps.lon));
        }
      }
    });
  }

  /**
   * Switch Between Map Mode and Plan Mode
   */
  switchMode(mode) {
    this.viewMode = mode;
    if (mode === 'map') {
      this.el.btnModeMap.classList.add('active');
      this.el.btnModePlan.classList.remove('active');
      this.el.mapContainer.classList.add('active');
      this.el.planContainer.classList.remove('active');
      if (this.leafletMap) {
        this.leafletMap.invalidateSize();
        if (this._pendingMapFit && this.geoData) {
          this._pendingMapFit = false;
          this.fitToGeoPDFExtent();
        }
      }
    } else {
      this.el.btnModePlan.classList.add('active');
      this.el.btnModeMap.classList.remove('active');
      this.el.planContainer.classList.add('active');
      this.el.mapContainer.classList.remove('active');
      this.fitPlanToScreen();
    }
    this._updateAttribution();
    if (this.isMeasuring || (this.measurePts && this.measurePts.length)) this.renderMeasure();
  }

  /**
   * Update Real-time Location Displays
   */
  updateLocationDisplay(pos) {
    const lat = pos.lat;
    const lon = pos.lon;
    const accuracy = pos.accuracy;

    // 1. Update Telemetry HUD
    this.el.lblLatLon.textContent = `${lat.toFixed(6)}°, ${lon.toFixed(6)}°`;
    this.el.lblAccuracy.textContent = `± ${accuracy.toFixed(1)} m (${pos.quality})`;

    // Speed & Bearing
    const speedStr = `${(pos.speed || 0).toFixed(1)} km/h`;
    this._speedStr = speedStr;
    this._updateHeadingText();

    // Grid Coordinates (MGA Zone 56 / Proj4)
    if (this.geoTransform) {
      const grid = this.geoTransform.toGrid(lat, lon);
      this.el.lblGrid.textContent = `E: ${grid.easting.toLocaleString('en-AU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} | N: ${grid.northing.toLocaleString('en-AU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;

      // Check proximity / site containment
      const rel = this.geoTransform.getRelativePosition(lat, lon);
      if (rel && !rel.inside) {
        this.el.proximityBanner.classList.add('active');
        this.el.proximityText.textContent = `Site plan is ${Math.round(rel.distanceMeters)} m ${rel.bearingText} (bearing ${rel.bearingDeg}°)`;
      } else {
        this.el.proximityBanner.classList.remove('active');
      }
    }

    // Markers and camera are drawn every frame from the smoothed position in renderNavFrame()
  }

  /**
   * Shared markup for the navigation arrow (map and plan views).
   * The .nav-rot element is rotated every frame; the beam shows the facing direction.
   */
  static navArrowHtml(id) {
    return `
      <div class="nav-arrow no-heading" id="${id}">
        <div class="nav-rot">
          <div class="nav-beam"></div>
          <svg class="nav-chevron" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
            <circle cx="20" cy="20" r="17" fill="#ffffff"/>
            <circle cx="20" cy="20" r="13.5" fill="#007aff"/>
            <path d="M20 9.5 L27.5 28 L20 23.6 L12.5 28 Z" fill="#ffffff"/>
          </svg>
        </div>
        <div class="nav-dot"></div>
      </div>`;
  }

  /**
   * Draw one animation frame of the smoothed position + heading.
   * Called ~60 times a second by NavSmoother while GPS / compass data is flowing.
   */
  renderNavFrame(state) {
    this.navState = state;
    const hasPos = state.lat !== null;
    const hasHeading = state.heading !== null;

    // --- Map view ---
    if (this.userMarker && this.leafletMap && hasPos) {
      const latlng = [state.lat, state.lon];
      if (!this.leafletMap.hasLayer(this.userMarker)) {
        this.accuracyCircle.addTo(this.leafletMap);
        this.userMarker.addTo(this.leafletMap);
      }
      this.userMarker.setLatLng(latlng);
      this.accuracyCircle.setLatLng(latlng);
      if (state.accuracy !== null && (this._lastAccRadius === null || Math.abs(state.accuracy - this._lastAccRadius) > 0.25)) {
        this.accuracyCircle.setRadius(state.accuracy);
        this._lastAccRadius = state.accuracy;
      }

      if (!this.leafletNavArrow || !this.leafletNavArrow.isConnected) {
        this.leafletNavArrow = document.getElementById('leaflet-nav-arrow');
      }
      this._applyArrow(this.leafletNavArrow, hasHeading ? state.headingUnwrapped : null);

      if (this.followMe && this.viewMode === 'map' && !this._mapZooming) {
        // Keep the arrow centred. Tiny per-frame pans look like a smooth glide.
        const size = this.leafletMap.getSize();
        const pt = this.leafletMap.latLngToContainerPoint(latlng);
        const dx = pt.x - size.x / 2;
        const dy = pt.y - size.y / 2;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          // Far away (e.g. just re-centred): glide quickly rather than snap
          const f = Math.hypot(dx, dy) > 400 ? 0.25 : 1;
          this.leafletMap.panBy([dx * f, dy * f], { animate: false });
        }
      }
    }

    // --- Plan view ---
    if (this.geoTransform && hasPos && this.el.planGpsMarker) {
      const canvasPt = this.geoTransform.gpsToCanvas(state.lat, state.lon);
      if (canvasPt) {
        const renderScale = this.pdfRenderer.scale || 2.0;
        const sx = canvasPt.x * renderScale;
        const sy = canvasPt.y * renderScale;

        if (this.followMe && this.viewMode === 'plan' && !this.isPanning) {
          const container = this.el.planContainer;
          this.planPanX = container.clientWidth / 2 - sx * this.planScale;
          this.planPanY = container.clientHeight / 2 - sy * this.planScale;
          this._updatePlanTransform();
        }

        // Marker sits outside the zoomed wrapper so it stays the same size at any zoom
        const px = this.planPanX + sx * this.planScale;
        const py = this.planPanY + sy * this.planScale;
        const m = this.el.planGpsMarker;
        m.style.display = 'block';
        m.style.transform = `translate3d(${px}px, ${py}px, 0)`;

        // The plan may not be drawn north-up: rotate the arrow by the plan's north direction
        let planHeading = null;
        if (hasHeading) {
          const north = this.geoTransform.gpsToCanvas(state.lat + 0.0002, state.lon);
          const northOffset = north ? Math.atan2(north.x - canvasPt.x, -(north.y - canvasPt.y)) * 180 / Math.PI : 0;
          planHeading = state.headingUnwrapped + northOffset;
        }
        if (!this.planNavArrow) this.planNavArrow = document.getElementById('plan-nav-arrow');
        this._applyArrow(this.planNavArrow, planHeading);
      }
    }

    // HUD heading text (a few times a second is plenty)
    const now = performance.now();
    if (now - this._lastHudHeadingAt > 300) {
      this._lastHudHeadingAt = now;
      this._updateHeadingText();
    }
  }

  _applyArrow(el, headingDeg) {
    if (!el) return;
    if (headingDeg === null) {
      if (!el.classList.contains('no-heading')) el.classList.add('no-heading');
      return;
    }
    if (el.classList.contains('no-heading')) el.classList.remove('no-heading');
    el.firstElementChild.style.transform = `rotate(${headingDeg.toFixed(2)}deg)`;
  }

  _updateHeadingText() {
    if (!this.el.lblSpeedBearing) return;
    const h = this.navState ? this.navState.heading : null;
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const headingStr = h !== null ? `${Math.round(h) % 360}° ${dirs[Math.round(h / 45) % 8]}` : '---°';
    this.el.lblSpeedBearing.textContent = `${this._speedStr || '0.0 km/h'} | ${headingStr}`;
  }

  async _requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
      }
    } catch (e) {
      // Not supported or not allowed (e.g. low battery); the app works without it
    }
  }

  /**
   * Center view on current user location
   */
  centerOnUser() {
    if (!this.currentPosition) {
      this.showToast('Waiting for GPS satellite fix...');
      return;
    }
    // Re-centre and resume following; renderNavFrame glides the view to the arrow
    if (this.viewMode === 'map' && this.leafletMap && this.leafletMap.getZoom() < 17) {
      const p = this.navState && this.navState.lat !== null ? this.navState : this.currentPosition;
      this.leafletMap.setView([p.lat, p.lon], 18, { animate: true });
    }
    this.setFollowMe(true);
  }

  /**
   * Toggle Follow Me Mode
   */
  toggleFollowMe() {
    this.setFollowMe(!this.followMe, true);
  }

  setFollowMe(on, announce = false) {
    if (this.followMe === on) return;
    this.followMe = on;
    this.el.btnFollowMe.classList.toggle('active', on);
    this.el.btnLocateMe.classList.toggle('attention', !on);
    this._applyFollowZoomMode();
    if (announce || on) this.showToast(on ? 'Following your location' : 'Follow Me: OFF');
  }

  /** While following, pinch / wheel zoom keeps the arrow in the middle of the screen */
  _applyFollowZoomMode() {
    if (!this.leafletMap) return;
    this.leafletMap.options.touchZoom = this.followMe ? 'center' : true;
    this.leafletMap.options.scrollWheelZoom = this.followMe ? 'center' : true;
  }

  /**
   * Fit view to GeoPDF bounds
   */
  fitToGeoPDFExtent() {
    if (!this.geoData) return;

    if (this.viewMode === 'map' && this.leafletMap) {
      const b = this.geoData.boundsLatLng;
      this.leafletMap.fitBounds([[b.south, b.west], [b.north, b.east]], { padding: [40, 40] });
    } else {
      this.fitPlanToScreen();
    }
  }

  /**
   * Copy Real-time Coordinates to Clipboard
   */
  copyCoordinates() {
    if (!this.currentPosition) return;
    const lat = this.currentPosition.lat;
    const lon = this.currentPosition.lon;

    let text = `Lat: ${lat.toFixed(6)}, Lon: ${lon.toFixed(6)}`;
    if (this.geoTransform) {
      const g = this.geoTransform.toGrid(lat, lon);
      text += ` | ${g.crs}: Easting ${g.easting.toFixed(2)}, Northing ${g.northing.toFixed(2)}`;
    }

    navigator.clipboard.writeText(text).then(() => {
      this.showToast('Coordinates copied to clipboard!');
    }).catch(() => {
      this.showToast(text);
    });
  }

  /**
   * Toggle Walk Simulation (for desktop/office testing)
   */
  toggleSimulation() {
    if (!this.geoData) {
      this.showToast('Please load a GeoPDF first');
      return;
    }

    if (this.gpsTracker.isSimulating) {
      this.gpsTracker.stopSimulation();
      this.nav.reset();
      this.gpsTracker.start();
      this.el.btnHudSimulate.classList.remove('active');
      this.showToast('Walk Simulation Stopped');
    } else {
      this.nav.reset();
      this.gpsTracker.startSimulation(this.geoData.boundsLatLng);
      this.setFollowMe(true);
      this.el.btnHudSimulate.classList.add('active');
      this.showToast('Simulating live walking track across site plan...');
    }
  }

  /**
   * Handle Click / Tap on Map or Plan for inspection
   */
  handleMapClick(latlng) {
    if (this.isMeasuring) {
      this.addMeasurePoint(latlng);
      return;
    }

    let msg = `Lat: ${latlng.lat.toFixed(6)}, Lon: ${latlng.lng.toFixed(6)}`;
    if (this.geoTransform) {
      const g = this.geoTransform.toGrid(latlng.lat, latlng.lng);
      msg += `\n${g.crs}\nE: ${g.easting.toFixed(2)} m | N: ${g.northing.toFixed(2)} m`;
    }

    if (this.leafletMap && this.viewMode === 'map') {
      const div = document.createElement('div');
      div.className = 'inspect-popup';
      div.innerHTML = `<strong>Inspection Point</strong><br>${TeraniaGeoApp.esc(msg).replace(/\n/g, '<br>')}
        <button type="button" class="inspect-drop-btn">Drop pin here</button>`;
      const popup = L.popup().setLatLng(latlng).setContent(div);
      div.querySelector('.inspect-drop-btn').addEventListener('click', () => {
        this.leafletMap.closePopup(popup);
        this.openAddWaypointModal(latlng);
      });
      popup.openOn(this.leafletMap);
    } else {
      this.showToast(msg);
    }
  }

  /* ======================================================================
   * Field pins: drop, photos, map / plan markers, details, export
   * ====================================================================== */

  static esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** Where a new pin goes: an explicit point, else your GPS position, else the screen centre */
  _resolvePinLocation(at) {
    if (at) {
      return { lat: at.lat, lon: at.lng !== undefined ? at.lng : at.lon, accuracy: null, altitude: null, source: 'tap' };
    }
    if (this.currentPosition) {
      // The smoothed position averages out jitter while standing still
      const s = this.navState && this.navState.lat !== null ? this.navState : this.currentPosition;
      return {
        lat: s.lat,
        lon: s.lon,
        accuracy: this.currentPosition.accuracy,
        altitude: this.currentPosition.altitude,
        source: 'gps'
      };
    }
    const c = this._screenCentreLatLon();
    return c ? { lat: c.lat, lon: c.lon, accuracy: null, altitude: null, source: 'centre' } : null;
  }

  _screenCentreLatLon() {
    if (this.viewMode === 'map' && this.leafletMap) {
      const c = this.leafletMap.getCenter();
      return { lat: c.lat, lon: c.lng };
    }
    if (this.viewMode === 'plan' && this.geoTransform) {
      const container = this.el.planContainer;
      const renderScale = this.pdfRenderer.scale || 2.0;
      const x = (container.clientWidth / 2 - this.planPanX) / this.planScale / renderScale;
      const y = (container.clientHeight / 2 - this.planPanY) / this.planScale / renderScale;
      return this.geoTransform.canvasToGps(x, y);
    }
    return null;
  }

  /**
   * Open the Drop Pin dialog
   * @param {L.LatLng|{lat,lon}} [at] drop at this point instead of the GPS position
   */
  openAddWaypointModal(at = null) {
    const loc = this._resolvePinLocation(at);
    if (!loc) {
      this.showToast('Load a plan or wait for a GPS fix to drop a pin');
      return;
    }
    this._pendingPinLoc = loc;
    this._discardPendingPhotos();

    const text = {
      gps: `At your GPS location${typeof loc.accuracy === 'number' ? ` (&plusmn; ${loc.accuracy.toFixed(1)} m)` : ''}`,
      tap: 'At the point you tapped',
      centre: 'No GPS fix yet: the pin goes at the centre of the screen'
    }[loc.source];
    this.el.lblPinLocation.innerHTML = text;
    this.el.lblPinLocation.classList.toggle('warn', loc.source === 'centre');

    this.el.inputWpName.value = `Point ${this.fieldTools.waypoints.length + 1}`;
    this.el.inputWpNotes.value = '';
    this._renderPendingPhotos();
    this.el.modalWaypoint.classList.add('active');
  }

  closeWaypointModal() {
    this.el.modalWaypoint.classList.remove('active');
    this._discardPendingPhotos();
  }

  _discardPendingPhotos() {
    (this._pendingPhotos || []).forEach(p => p.url && URL.revokeObjectURL(p.url));
    this._pendingPhotos = [];
  }

  async saveWaypoint() {
    const loc = this._pendingPinLoc;
    if (!loc) return;
    if (this._photoBusy) {
      this.showToast('Still processing a photo, one moment...');
      return;
    }
    const name = this.el.inputWpName.value.trim() || 'Pin';
    const cat = this.el.selectWpCategory.value;
    const note = this.el.inputWpNotes.value.trim();

    let easting = null, northing = null;
    if (this.geoTransform) {
      const g = this.geoTransform.toGrid(loc.lat, loc.lon);
      easting = g.easting;
      northing = g.northing;
    }

    const wp = this.fieldTools.addWaypoint({
      name,
      category: cat,
      note,
      lat: loc.lat,
      lon: loc.lon,
      easting,
      northing,
      altitude: typeof loc.altitude === 'number' ? loc.altitude : null,
      accuracy: typeof loc.accuracy === 'number' ? loc.accuracy : null,
      source: loc.source,
      photos: []
    });

    const pending = this._pendingPhotos || [];
    this._pendingPhotos = [];
    this.el.modalWaypoint.classList.remove('active');
    this._pendingPinLoc = null;

    let saved = 0;
    for (const p of pending) {
      try {
        await this._storePhoto(wp.id, p.data);
        saved++;
      } catch (e) {
        console.warn('Photo could not be saved', e);
      }
      URL.revokeObjectURL(p.url);
    }

    this._refreshPins();
    if (pending.length && saved < pending.length) {
      this.showToast(`Pin "${name}" saved, but ${pending.length - saved} photo(s) could not be stored (device storage full?)`);
    } else {
      this.showToast(`Pin "${name}" saved${saved ? ` with ${saved} photo${saved > 1 ? 's' : ''}` : ''}`);
    }
  }

  /** Save a processed photo to IndexedDB and link it to a pin */
  async _storePhoto(wpId, data) {
    const id = 'ph_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    await this.photoStore.put({
      id,
      wpId,
      blob: data.blob,
      thumb: data.thumb,
      width: data.width,
      height: data.height,
      takenAt: data.takenAt,
      originalName: data.originalName
    });
    const wp = this.fieldTools.getWaypoint(wpId);
    if (wp) this.fieldTools.updateWaypoint(wpId, { photos: [...(wp.photos || []), id] });
    this._requestPersistentStorage();
    return id;
  }

  /** Ask the browser not to clear stored photos when space runs low (best effort) */
  _requestPersistentStorage() {
    if (this._persistAsked) return;
    this._persistAsked = true;
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch (e) { /* ignore */ }
  }

  /** Open the camera or the gallery for the new pin ('new') or an existing pin (its id) */
  pickPhoto(target, source) {
    if (!this.photoStore.supported) {
      this.showToast('Photos are not supported in this browser');
      return;
    }
    const wp = target === 'new' ? null : this.fieldTools.getWaypoint(target);
    const count = target === 'new' ? (this._pendingPhotos || []).length : ((wp && wp.photos) || []).length;
    if (count >= TeraniaGeoApp.MAX_PHOTOS_PER_PIN) {
      this.showToast(`Up to ${TeraniaGeoApp.MAX_PHOTOS_PER_PIN} photos per pin`);
      return;
    }
    this._photoTarget = target;
    const input = source === 'camera' ? this.el.inputPhotoCamera : this.el.inputPhotoGallery;
    input.value = '';
    input.click();
  }

  async handlePhotoFiles(fileList) {
    const files = Array.from(fileList || []).filter(f => /^image\//.test(f.type) || !f.type);
    if (!files.length) return;
    const target = this._photoTarget;
    this._photoBusy = true;
    this._setPhotoBusyUi(target, true);

    let added = 0, failed = 0;
    for (const file of files) {
      const wp = target === 'new' ? null : this.fieldTools.getWaypoint(target);
      const count = target === 'new' ? this._pendingPhotos.length : ((wp && wp.photos) || []).length;
      if (count >= TeraniaGeoApp.MAX_PHOTOS_PER_PIN) {
        this.showToast(`Up to ${TeraniaGeoApp.MAX_PHOTOS_PER_PIN} photos per pin`);
        break;
      }
      try {
        const data = await PinPhotoProcessor.process(file);
        if (target === 'new') {
          // Dialog may have been cancelled while processing
          if (!this.el.modalWaypoint.classList.contains('active')) break;
          this._pendingPhotos.push({ data, url: URL.createObjectURL(data.thumb) });
        } else {
          await this._storePhoto(target, data);
        }
        added++;
      } catch (e) {
        console.warn('Photo failed', e);
        failed++;
      }
    }

    this._photoBusy = false;
    this._setPhotoBusyUi(target, false);
    if (target === 'new') {
      this._renderPendingPhotos();
    } else {
      this._refreshPins();
      if (this._openPinId === target) this.openPinDetails(target);
    }
    if (failed) this.showToast(`${failed} photo(s) could not be read`);
    else if (added && target !== 'new') this.showToast(`Photo added to pin`);
  }

  _setPhotoBusyUi(target, busy) {
    const strip = target === 'new' ? this.el.wpPhotoStrip : this.el.pinDetailPhotos;
    if (!strip) return;
    const existing = strip.querySelector('.photo-thumb.busy');
    if (busy && !existing) {
      const d = document.createElement('div');
      d.className = 'photo-thumb busy';
      d.innerHTML = '<span class="spinner"></span>';
      strip.appendChild(d);
    } else if (!busy && existing) {
      existing.remove();
    }
  }

  _renderPendingPhotos() {
    const strip = this.el.wpPhotoStrip;
    strip.innerHTML = '';
    this._pendingPhotos.forEach((p, i) => {
      const d = document.createElement('div');
      d.className = 'photo-thumb';
      d.innerHTML = `<img src="${p.url}" alt="Photo ${i + 1}"><button type="button" class="photo-remove" aria-label="Remove photo">&times;</button>`;
      d.querySelector('.photo-remove').addEventListener('click', () => {
        URL.revokeObjectURL(p.url);
        this._pendingPhotos.splice(this._pendingPhotos.indexOf(p), 1);
        this._renderPendingPhotos();
      });
      strip.appendChild(d);
    });
    strip.classList.toggle('empty', this._pendingPhotos.length === 0);
  }

  /** Thumbnail object URL for a stored photo (cached) */
  async _thumbUrl(photoId) {
    if (this._thumbUrls.has(photoId)) return this._thumbUrls.get(photoId);
    const rec = await this.photoStore.get(photoId);
    if (!rec) return null;
    const url = URL.createObjectURL(rec.thumb || rec.blob);
    this._thumbUrls.set(photoId, url);
    return url;
  }

  _forgetThumb(photoId) {
    const url = this._thumbUrls.get(photoId);
    if (url) URL.revokeObjectURL(url);
    this._thumbUrls.delete(photoId);
  }

  /** Redraw pins everywhere after a change */
  _refreshPins() {
    this.renderWaypointsOnMap();
    this.renderPlanPins();
    this.updateDrawerWaypoints();
  }

  _pinIconHtml(w) {
    const colour = PinCategoryColour(w.category).hex;
    const n = (w.photos || []).length;
    return `
      <div class="pin-marker" style="--pin-colour: ${colour}">
        <svg viewBox="0 0 28 36" width="28" height="36" aria-hidden="true">
          <path d="M14 1C7 1 1.5 6.4 1.5 13.3 1.5 22.5 14 35 14 35s12.5-12.5 12.5-21.7C26.5 6.4 21 1 14 1z" fill="var(--pin-colour)" stroke="#ffffff" stroke-width="2"/>
          <circle cx="14" cy="13" r="4.6" fill="#ffffff"/>
        </svg>
        ${n ? `<span class="pin-photo-badge" title="${n} photo${n > 1 ? 's' : ''}"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg></span>` : ''}
      </div>`;
  }

  renderWaypointsOnMap() {
    if (!this.leafletMap) return;

    if (!this.waypointLayerGroup) {
      this.waypointLayerGroup = L.layerGroup().addTo(this.leafletMap);
    }
    this.waypointLayerGroup.clearLayers();

    this.fieldTools.waypoints.forEach(w => {
      const marker = L.marker([w.lat, w.lon], {
        icon: L.divIcon({
          className: 'pin-div-icon',
          html: this._pinIconHtml(w),
          iconSize: [28, 36],
          iconAnchor: [14, 35]
        }),
        title: w.name,
        zIndexOffset: 500
      });
      marker.on('click', () => this.openPinDetails(w.id));
      this.waypointLayerGroup.addLayer(marker);
    });
  }

  /** Pins on the plan sheet: kept outside the zoomed wrapper so they stay the same size */
  renderPlanPins() {
    const layer = this.el.planPinsLayer;
    if (!layer) return;
    layer.innerHTML = '';
    this._planPins = [];
    if (!this.geoTransform) return;
    const renderScale = this.pdfRenderer.scale || 2.0;

    this.fieldTools.waypoints.forEach(w => {
      const pt = this.geoTransform.gpsToCanvas(w.lat, w.lon);
      if (!pt) return;
      const el = document.createElement('div');
      el.className = 'plan-pin';
      el.title = w.name;
      el.innerHTML = this._pinIconHtml(w);
      el.addEventListener('click', e => {
        e.stopPropagation();
        if (!this._panMoved) this.openPinDetails(w.id);
      });
      layer.appendChild(el);
      this._planPins.push({ el, x: pt.x * renderScale, y: pt.y * renderScale });
    });
    this._positionPlanPins();
  }

  _positionPlanPins() {
    if (!this._planPins) return;
    for (const p of this._planPins) {
      const px = this.planPanX + p.x * this.planScale;
      const py = this.planPanY + p.y * this.planScale;
      p.el.style.transform = `translate3d(${px}px, ${py}px, 0)`;
    }
  }

  openDrawer() {
    this.updateDrawerWaypoints();
    this.el.drawerBackdrop.classList.add('active');
    this.el.sideDrawer.classList.add('active');
  }

  closeDrawer() {
    this.el.drawerBackdrop.classList.remove('active');
    this.el.sideDrawer.classList.remove('active');
  }

  updateDrawerWaypoints() {
    const wps = this.fieldTools.waypoints;
    const photoCount = wps.reduce((s, w) => s + ((w.photos && w.photos.length) || 0), 0);
    this.el.lblPinSummary.textContent = wps.length
      ? `${wps.length} pin${wps.length > 1 ? 's' : ''}${photoCount ? `, ${photoCount} photo${photoCount > 1 ? 's' : ''}` : ''}`
      : 'No pins yet';

    if (wps.length === 0) {
      this.el.waypointsContainer.innerHTML = '<p style="color: var(--color-neutral); font-size: 0.9rem; text-align: center; margin-top: 2rem;">No pins recorded yet. Tap "Drop Pin" to save a site feature or inspection mark.</p>';
      return;
    }

    const esc = TeraniaGeoApp.esc;
    let html = '';
    wps.forEach((w, i) => {
      const n = (w.photos || []).length;
      html += `
        <button type="button" class="waypoint-item" data-wp="${esc(w.id)}">
          <div class="waypoint-thumb" data-photo="${n ? esc(w.photos[0]) : ''}" style="--pin-colour: ${PinCategoryColour(w.category).hex}">
            ${n ? '' : `<span>${i + 1}</span>`}
            ${n > 1 ? `<span class="waypoint-thumb-count">${n}</span>` : ''}
          </div>
          <div class="waypoint-body">
            <div class="waypoint-header">
              <span class="waypoint-name">${esc(w.name)}</span>
              <span class="waypoint-cat">${esc(w.category)}</span>
            </div>
            <div class="waypoint-coords">
              ${typeof w.easting === 'number' ? `E ${w.easting.toFixed(1)} N ${w.northing.toFixed(1)}` : `${w.lat.toFixed(6)}°, ${w.lon.toFixed(6)}°`}
            </div>
            ${w.note ? `<div class="waypoint-note">${esc(w.note)}</div>` : ''}
          </div>
        </button>
      `;
    });

    this.el.waypointsContainer.innerHTML = html;
    this.el.waypointsContainer.querySelectorAll('.waypoint-item').forEach(item => {
      item.addEventListener('click', () => this.openPinDetails(item.dataset.wp));
    });
    // Fill thumbnails asynchronously
    this.el.waypointsContainer.querySelectorAll('.waypoint-thumb[data-photo]').forEach(async t => {
      if (!t.dataset.photo) return;
      const url = await this._thumbUrl(t.dataset.photo).catch(() => null);
      if (url) t.style.backgroundImage = `url("${url}")`;
    });
  }

  /** Pin details: notes, coordinates and photos, with add / delete */
  async openPinDetails(id) {
    const w = this.fieldTools.getWaypoint(id);
    if (!w) return;
    // While measuring, tapping a pin measures to it (snaps to the pin)
    if (this.isMeasuring) {
      this.addMeasurePoint({ lat: w.lat, lon: w.lon });
      return;
    }
    this._openPinId = id;
    const esc = TeraniaGeoApp.esc;

    this.el.pinDetailName.textContent = w.name;
    this.el.pinDetailCat.textContent = w.category;
    const when = new Date(w.timestamp);
    const rows = [
      ['Lat / Lon', `${w.lat.toFixed(7)}, ${w.lon.toFixed(7)}`],
      typeof w.easting === 'number' ? ['E / N', `${w.easting.toFixed(2)} / ${w.northing.toFixed(2)}`] : null,
      typeof w.accuracy === 'number' ? ['GPS accuracy', `± ${w.accuracy.toFixed(1)} m`] : (w.source === 'tap' ? ['Position', 'Placed by tapping the map'] : (w.source === 'centre' ? ['Position', 'Placed at screen centre (no GPS)'] : null)),
      ['Recorded', isNaN(when) ? w.timestamp : when.toLocaleString('en-AU')]
    ].filter(Boolean);
    this.el.pinDetailMeta.innerHTML =
      rows.map(([k, v]) => `<div class="pin-meta-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('') +
      (w.note ? `<p class="pin-detail-note">${esc(w.note)}</p>` : '');

    const strip = this.el.pinDetailPhotos;
    strip.innerHTML = '';
    const photos = w.photos || [];
    strip.classList.toggle('empty', photos.length === 0);
    for (const pid of photos) {
      const d = document.createElement('button');
      d.type = 'button';
      d.className = 'photo-thumb';
      d.addEventListener('click', () => this.openPhotoViewer(pid, id));
      strip.appendChild(d);
      this._thumbUrl(pid).then(url => {
        if (url) d.innerHTML = `<img src="${url}" alt="Pin photo">`;
        else d.classList.add('missing');
      }).catch(() => d.classList.add('missing'));
    }

    this.el.modalPin.classList.add('active');
  }

  closePinDetails() {
    this.el.modalPin.classList.remove('active');
    this._openPinId = null;
  }

  async openPhotoViewer(photoId, wpId) {
    const rec = await this.photoStore.get(photoId).catch(() => null);
    if (!rec) {
      this.showToast('Photo not found on this device');
      return;
    }
    if (this._viewerUrl) URL.revokeObjectURL(this._viewerUrl);
    this._viewerUrl = URL.createObjectURL(rec.blob);
    this._viewerPhoto = { photoId, wpId };
    const w = this.fieldTools.getWaypoint(wpId);
    const idx = w ? (w.photos || []).indexOf(photoId) + 1 : 1;
    this.el.photoViewerImg.src = this._viewerUrl;
    this.el.photoViewerCaption.textContent = `${w ? w.name : 'Pin'} · photo ${idx} of ${w ? w.photos.length : 1}`;
    this.el.photoViewer.classList.add('active');
  }

  closePhotoViewer() {
    this.el.photoViewer.classList.remove('active');
    this.el.photoViewerImg.removeAttribute('src');
    if (this._viewerUrl) URL.revokeObjectURL(this._viewerUrl);
    this._viewerUrl = null;
    this._viewerPhoto = null;
  }

  async deleteViewerPhoto() {
    if (!this._viewerPhoto) return;
    const { photoId, wpId } = this._viewerPhoto;
    if (!window.confirm('Delete this photo? This cannot be undone.')) return;
    const w = this.fieldTools.getWaypoint(wpId);
    if (w) this.fieldTools.updateWaypoint(wpId, { photos: (w.photos || []).filter(p => p !== photoId) });
    await this.photoStore.delete(photoId).catch(() => {});
    this._forgetThumb(photoId);
    this.closePhotoViewer();
    this._refreshPins();
    if (this._openPinId === wpId) this.openPinDetails(wpId);
  }

  panToWaypoint(id) {
    const wp = this.fieldTools.getWaypoint(id);
    if (!wp) return;
    this.closeDrawer();
    this.closePinDetails();
    // Otherwise Follow Me would pull the view straight back to you
    this.setFollowMe(false);
    if (this.viewMode === 'map' && this.leafletMap) {
      this.leafletMap.setView([wp.lat, wp.lon], Math.max(this.leafletMap.getZoom(), 19), { animate: true });
    } else if (this.viewMode === 'plan' && this.geoTransform) {
      const pt = this.geoTransform.gpsToCanvas(wp.lat, wp.lon);
      if (pt) {
        const renderScale = this.pdfRenderer.scale || 2.0;
        const container = this.el.planContainer;
        this.planPanX = container.clientWidth / 2 - pt.x * renderScale * this.planScale;
        this.planPanY = container.clientHeight / 2 - pt.y * renderScale * this.planScale;
        this._updatePlanTransform();
      }
    }
  }

  async deleteWaypoint(id) {
    const w = this.fieldTools.getWaypoint(id);
    if (!w) return;
    const n = (w.photos || []).length;
    if (!window.confirm(`Delete pin "${w.name}"${n ? ` and its ${n} photo${n > 1 ? 's' : ''}` : ''}? This cannot be undone.`)) return;
    (w.photos || []).forEach(p => this._forgetThumb(p));
    this.fieldTools.removeWaypoint(id);
    this.photoStore.deleteForPin(id).catch(() => {});
    this.closePinDetails();
    this._refreshPins();
  }

  /* ---------------- Export ---------------- */

  _exportBaseName() {
    const raw = this.currentSiteCode || (this.geoData && this.geoData.name) || 'Terania';
    const base = String(raw).replace(/\.pdf$/i, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'Terania';
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${base}_pins_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  _exporter() {
    return new PinExporter(this.photoStore, {
      title: this.currentSiteCode || (this.geoData && this.geoData.name) || 'Terania field pins',
      crsName: this.geoTransform ? this.geoTransform.crsName : null,
      gridLabel: this.geoTransform ? this.geoTransform.crsName : 'Grid'
    });
  }

  async openExportModal() {
    const wps = this.fieldTools.waypoints;
    if (!wps.length) {
      this.showToast('No pins to export yet');
      return;
    }
    this._exportFile = null;
    this.el.exportChoices.style.display = '';
    this.el.exportReady.style.display = 'none';
    const photos = wps.reduce((s, w) => s + ((w.photos && w.photos.length) || 0), 0);
    const base = `${wps.length} pin${wps.length > 1 ? 's' : ''}, ${photos} photo${photos === 1 ? '' : 's'}`;
    this.el.lblExportSummary.textContent = base;
    this.el.modalExport.classList.add('active');
    if (photos) {
      const bytes = await this.photoStore.totalBytes().catch(() => 0);
      // Thumbnails are not exported; full-size is roughly 90% of the total
      if (bytes) this.el.lblExportSummary.textContent = `${base} (about ${(bytes * 0.9 / 1048576).toFixed(1)} MB)`;
    }
  }

  async buildExport(format) {
    if (this._exportBusy) return;
    this._exportBusy = true;
    const wps = this.fieldTools.waypoints.slice();
    const exporter = this._exporter();
    const name = this._exportBaseName();
    const progress = (done, total) => {
      this.el.lblExportSummary.textContent = `Preparing photos ${done} of ${total}...`;
    };
    this.el.lblExportSummary.textContent = 'Preparing export...';
    this.el.exportChoices.classList.add('busy');

    try {
      let blob, fileName, type;
      if (format === 'kmz') {
        blob = await exporter.buildKmz(wps, progress);
        fileName = `${name}.kmz`;
        type = 'application/vnd.google-earth.kmz';
      } else if (format === 'zip') {
        blob = await exporter.buildZip(wps, progress);
        fileName = `${name}.zip`;
        type = 'application/zip';
      } else {
        blob = new Blob([exporter.buildCsv(wps, null)], { type: 'text/csv;charset=utf-8' });
        fileName = `${name}.csv`;
        type = 'text/csv';
      }
      this._exportFile = { blob, fileName, type };

      const mb = blob.size / 1048576;
      this.el.lblExportFile.textContent = `${fileName} · ${mb >= 0.1 ? mb.toFixed(1) + ' MB' : Math.max(1, Math.round(blob.size / 1024)) + ' KB'}`;
      this.el.lblExportSummary.textContent = 'Ready. Share it (email, Teams, Files, AirDrop) or download it.';
      // Share sheet only where the browser accepts this file type (iOS does; Android Chrome only shares some types)
      let canShare = false;
      try {
        const f = new File([blob], fileName, { type });
        canShare = !!(navigator.canShare && navigator.share && navigator.canShare({ files: [f] }));
      } catch (e) { canShare = false; }
      this.el.btnExportShare.style.display = canShare ? '' : 'none';
      this.el.exportChoices.style.display = 'none';
      this.el.exportReady.style.display = '';
    } catch (e) {
      console.error(e);
      this.el.lblExportSummary.textContent = 'Export failed: ' + (e.message || e);
    } finally {
      this._exportBusy = false;
      this.el.exportChoices.classList.remove('busy');
    }
  }

  async shareExport() {
    const f = this._exportFile;
    if (!f) return;
    try {
      await navigator.share({
        files: [new File([f.blob], f.fileName, { type: f.type })],
        title: f.fileName
      });
    } catch (e) {
      if (e && e.name === 'AbortError') return; // user closed the share sheet
      this.showToast('Sharing is not available, downloading instead');
      this.downloadExport();
    }
  }

  downloadExport() {
    const f = this._exportFile;
    if (f) this.fieldTools._downloadBlob(f.blob, f.fileName);
  }

  /* ---------------- GPS info panel ---------------- */

  setHudOpen(open) {
    this._hudOpen = !!open;
    try { localStorage.setItem('terania_geopdf_hud_open', open ? '1' : '0'); } catch (e) { /* ignore */ }
    this._applyHudState();
  }

  toggleHud() {
    if (!this.geoData) return;
    this.setHudOpen(!this._hudOpen);
  }

  _applyHudState() {
    const show = !!(this.geoData && this._hudOpen);
    this.el.telemetryHud.classList.toggle('active', show);
    this.el.btnToggleHud.classList.toggle('active', show);
    this.el.btnToggleHud.setAttribute('aria-pressed', show ? 'true' : 'false');
    this.el.btnToggleHud.title = show ? 'Hide GPS Info' : 'Show GPS Info';
    this._updateHudOffset();
  }

  /** Lift the Drop Pin button above the GPS panel while the panel is open */
  _updateHudOffset() {
    const hud = this.el.telemetryHud;
    let h = 0;
    if (hud.classList.contains('active')) {
      // Only lift it when the panel actually runs under the button (phones / narrow windows)
      const hudRight = hud.getBoundingClientRect().right;
      const fabLeft = this.el.btnDropPin.getBoundingClientRect().left;
      if (hudRight > fabLeft - 8) h = hud.offsetHeight;
    }
    document.documentElement.style.setProperty('--hud-offset', h ? `${h + 12}px` : '0px');
  }

  /* ======================================================================
   * Measure tool: tap points on the map or plan; labels on every segment;
   * a bar with the total, Undo, Clear and Done (easy to stop on a phone)
   * ====================================================================== */

  setLayerCardOpen(open) {
    this.el.layerCard.classList.toggle('active', open);
    this.el.btnToggleLayers.classList.toggle('active', open);
  }

  toggleMeasurement() {
    if (this.isMeasuring) this.stopMeasurement();
    else this.startMeasurement();
  }

  startMeasurement() {
    if (!this.geoData) return;
    this.isMeasuring = true;
    this.measurePts = [];
    this.el.btnMeasureTool.classList.add('active');
    this.el.measureBar.classList.add('active');
    document.body.classList.add('measuring');
    // Following would slide the map away from the points being tapped
    this.setFollowMe(false);
    if (this.leafletMap) this.leafletMap.closePopup();
    this.setLayerCardOpen(false);
    this.renderMeasure();
  }

  stopMeasurement() {
    this.isMeasuring = false;
    this.measurePts = [];
    this.el.btnMeasureTool.classList.remove('active');
    this.el.measureBar.classList.remove('active');
    document.body.classList.remove('measuring');
    this.renderMeasure();
  }

  addMeasurePoint(latlng) {
    const lat = latlng.lat;
    const lon = latlng.lng !== undefined ? latlng.lng : latlng.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') return;
    this.measurePts.push({ lat, lon });
    this.renderMeasure();
  }

  addMeasureMyLocation() {
    const s = this.navState && this.navState.lat !== null ? this.navState : this.currentPosition;
    if (!s) {
      this.showToast('No GPS position yet');
      return;
    }
    this.addMeasurePoint({ lat: s.lat, lon: s.lon });
  }

  undoMeasurePoint() {
    this.measurePts.pop();
    this.renderMeasure();
  }

  clearMeasure() {
    this.measurePts = [];
    this.renderMeasure();
  }

  /** Grid (MGA) distance and bearing when the plan has a projected CRS, else on the ellipsoid */
  _measureSegment(a, b) {
    const gt = this.geoTransform;
    if (gt) {
      const g1 = gt.toGrid(a.lat, a.lon);
      const g2 = gt.toGrid(b.lat, b.lon);
      if (g1.crs !== 'WGS84 Lat/Lon' && Math.abs(g1.easting) > 1000) {
        const dE = g2.easting - g1.easting;
        const dN = g2.northing - g1.northing;
        return {
          distance: Math.hypot(dE, dN),
          bearing: (Math.atan2(dE, dN) * 180 / Math.PI + 360) % 360,
          grid: true
        };
      }
      return {
        distance: gt.calculateDistance(a.lat, a.lon, b.lat, b.lon),
        bearing: gt.calculateBearing(a.lat, a.lon, b.lat, b.lon),
        grid: false
      };
    }
    return { distance: 0, bearing: 0, grid: false };
  }

  static fmtDistance(m) {
    if (m >= 1000) return `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km`;
    if (m >= 100) return `${m.toFixed(1)} m`;
    return `${m.toFixed(2)} m`;
  }

  /** Bearing as degrees and minutes, the way it reads on survey plans */
  static fmtBearing(deg) {
    let d = Math.floor(deg);
    let m = Math.round((deg - d) * 60);
    if (m === 60) { d = (d + 1) % 360; m = 0; }
    return `${String(d).padStart(3, '0')}°${String(m).padStart(2, '0')}'`;
  }

  _measureSummary() {
    const pts = this.measurePts || [];
    const segs = [];
    let total = 0;
    let grid = false;
    for (let i = 1; i < pts.length; i++) {
      const s = this._measureSegment(pts[i - 1], pts[i]);
      grid = s.grid;
      total += s.distance;
      segs.push(Object.assign({ a: pts[i - 1], b: pts[i] }, s));
    }
    return { pts, segs, total, grid };
  }

  renderMeasure() {
    const sum = this._measureSummary();
    this._measureSum = sum;

    // --- Bar ---
    if (this.isMeasuring) {
      const n = sum.pts.length;
      if (n === 0) {
        this.el.lblMeasureTotal.textContent = 'Tap the start point';
        this.el.lblMeasureSub.textContent = this.viewMode === 'plan' ? 'Tap on the plan to add points' : 'Tap on the map to add points';
      } else if (n === 1) {
        this.el.lblMeasureTotal.textContent = 'Tap the next point';
        this.el.lblMeasureSub.textContent = '1 point';
      } else {
        const last = sum.segs[sum.segs.length - 1];
        this.el.lblMeasureTotal.textContent = TeraniaGeoApp.fmtDistance(sum.total);
        this.el.lblMeasureSub.textContent = sum.segs.length > 1
          ? `${sum.segs.length} legs · last ${TeraniaGeoApp.fmtDistance(last.distance)} @ ${TeraniaGeoApp.fmtBearing(last.bearing)}${sum.grid ? ' grid' : ''}`
          : `Bearing ${TeraniaGeoApp.fmtBearing(last.bearing)}${sum.grid ? ' (grid)' : ''} · ${this.geoTransform ? this.geoTransform.bearingToCompass(last.bearing) : ''}`;
      }
      this.el.btnMeasureUndo.disabled = n === 0;
      this.el.btnMeasureClear.disabled = n === 0;
    }

    // --- Map view ---
    if (this.leafletMap) {
      if (!this.measureLayer) this.measureLayer = L.layerGroup().addTo(this.leafletMap);
      this.measureLayer.clearLayers();
      if (sum.pts.length) {
        const ll = sum.pts.map(p => [p.lat, p.lon]);
        if (ll.length > 1) {
          L.polyline(ll, { color: '#ffffff', weight: 7, opacity: 0.9, interactive: false }).addTo(this.measureLayer);
          L.polyline(ll, { color: '#e8590c', weight: 3.5, interactive: false }).addTo(this.measureLayer);
        }
        ll.forEach((p, i) => {
          L.circleMarker(p, {
            radius: i === 0 ? 7 : 6, color: '#ffffff', weight: 2.5,
            fillColor: i === 0 ? '#143733' : '#e8590c', fillOpacity: 1, interactive: false
          }).addTo(this.measureLayer);
        });
        sum.segs.forEach(s => {
          L.marker([(s.a.lat + s.b.lat) / 2, (s.a.lon + s.b.lon) / 2], {
            icon: L.divIcon({ className: 'measure-label-icon', html: `<span class="measure-label">${TeraniaGeoApp.fmtDistance(s.distance)}</span>`, iconSize: [0, 0] }),
            interactive: false, keyboard: false
          }).addTo(this.measureLayer);
        });
        if (sum.segs.length > 1) {
          const end = sum.pts[sum.pts.length - 1];
          L.marker([end.lat, end.lon], {
            icon: L.divIcon({ className: 'measure-label-icon', html: `<span class="measure-label total">Total ${TeraniaGeoApp.fmtDistance(sum.total)}</span>`, iconSize: [0, 0] }),
            interactive: false, keyboard: false, zIndexOffset: 100
          }).addTo(this.measureLayer);
        }
      }
    }

    // --- Plan view ---
    this._renderPlanMeasure();
  }

  /** Plan view drawing: SVG in screen pixels, redrawn whenever the plan moves */
  _renderPlanMeasure() {
    const svg = this.el.planMeasureLayer;
    if (!svg) return;
    const sum = this._measureSum;
    if (!sum || !sum.pts.length || !this.geoTransform) {
      if (svg.firstChild) svg.innerHTML = '';
      return;
    }
    const rs = this.pdfRenderer.scale || 2.0;
    const toScreen = p => {
      const c = this.geoTransform.gpsToCanvas(p.lat, p.lon);
      return c ? [this.planPanX + c.x * rs * this.planScale, this.planPanY + c.y * rs * this.planScale] : null;
    };
    const xy = sum.pts.map(toScreen);
    if (xy.some(p => !p)) { svg.innerHTML = ''; return; }

    const line = xy.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    let html = '';
    if (xy.length > 1) {
      html += `<polyline points="${line}" fill="none" stroke="#ffffff" stroke-width="7" stroke-linejoin="round" stroke-linecap="round" opacity="0.9"/>`;
      html += `<polyline points="${line}" fill="none" stroke="#e8590c" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    xy.forEach((p, i) => {
      html += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${i === 0 ? 7 : 6}" fill="${i === 0 ? '#143733' : '#e8590c'}" stroke="#ffffff" stroke-width="2.5"/>`;
    });
    const label = (x, y, text, total) => {
      const w = text.length * 7.4 + 14;
      return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
        <rect x="${(-w / 2).toFixed(1)}" y="-12" width="${w.toFixed(1)}" height="24" rx="3" fill="${total ? '#143733' : '#ffffff'}" stroke="${total ? '#143733' : '#e8590c'}" stroke-width="1.5"/>
        <text x="0" y="4.5" text-anchor="middle" font-size="13" font-weight="700" fill="${total ? '#ffffff' : '#111111'}">${text}</text></g>`;
    };
    sum.segs.forEach((s, i) => {
      const a = xy[i], b = xy[i + 1];
      html += label((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, TeraniaGeoApp.fmtDistance(s.distance), false);
    });
    if (sum.segs.length > 1) {
      const e = xy[xy.length - 1];
      html += label(e[0], e[1] - 26, `Total ${TeraniaGeoApp.fmtDistance(sum.total)}`, true);
    }
    svg.innerHTML = html;
  }

  /**
   * Open Plan Metadata Modal
   */
  openInfoModal() {
    if (!this.geoData) return;

    let html = `
      <table style="width: 100%; border-collapse: collapse;">
        <tr style="border-bottom: 1px solid #eee;"><td style="padding: 6px 0; font-weight: 700;">Plan Title:</td><td>${this.geoData.name || 'N/A'}</td></tr>
        <tr style="border-bottom: 1px solid #eee;"><td style="padding: 6px 0; font-weight: 700;">Standard:</td><td>${this.geoData.standard}</td></tr>
        <tr style="border-bottom: 1px solid #eee;"><td style="padding: 6px 0; font-weight: 700;">CRS / Projection:</td><td>${this.geoTransform.crsName}</td></tr>
        <tr style="border-bottom: 1px solid #eee;"><td style="padding: 6px 0; font-weight: 700;">EPSG Code:</td><td>${this.geoTransform.crsCode}</td></tr>
        <tr style="border-bottom: 1px solid #eee;"><td style="padding: 6px 0; font-weight: 700;">Ground Control Points:</td><td>${this.geoData.gcps ? this.geoData.gcps.length : 0} points</td></tr>
        <tr style="border-bottom: 1px solid #eee;"><td style="padding: 6px 0; font-weight: 700;">Page Dimensions:</td><td>${Math.round(this.geoData.mediaBox[2])} &times; ${Math.round(this.geoData.mediaBox[3])} pt</td></tr>
      </table>
    `;

    if (this.geoData.boundsLatLng) {
      const b = this.geoData.boundsLatLng;
      html += `
        <h4 style="margin-top: 1rem; margin-bottom: 0.5rem; color: var(--color-primary);">Geographic Extent (WGS84)</h4>
        <div style="font-size: 0.8rem; background: #f5f7f6; padding: 0.6rem; border-radius: 6px;">
          North: ${b.north.toFixed(6)}°<br>
          South: ${b.south.toFixed(6)}°<br>
          East: ${b.east.toFixed(6)}°<br>
          West: ${b.west.toFixed(6)}°
        </div>
      `;
    }

    this.el.infoContent.innerHTML = html;
    this.el.modalInfo.classList.add('active');
  }

  showToast(message) {
    this.el.toast.textContent = message;
    this.el.toast.classList.add('show');
    clearTimeout(this._toastTimeout);
    this._toastTimeout = setTimeout(() => {
      this.el.toast.classList.remove('show');
    }, 3200);
  }
}

// Instantiate on DOM load
window.addEventListener('DOMContentLoaded', () => {
  window.appInstance = new TeraniaGeoApp();
});
