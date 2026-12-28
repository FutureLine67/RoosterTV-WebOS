import { canResolveMediaServerStream } from "../../../data/mediaserver/mediaServerRepository.js";
import { loadPlayerShuffleWatched } from "./playerEpisodeShuffle.js";
import { activeStreamLinkProfile } from "../../../data/local/streamLinkCacheStore.js";
import { sourceFallbackKey } from "../../../core/player/sourceFallback.js";
import { PluginRuntime } from "../../../core/player/pluginRuntime.js";
import { currentContentEndPercent } from "../../../core/player/playerContentEndPolicy.js";
import { suspendIdleArtworkWorkers, suspendIdleHomeArtworkWorkers } from "../../images/tvPosterRescaler.js";
/* global __NUVIO_APP_VERSION__ */
import * as internals from "./playerScreenContext.js";
import { initializePlayerMountState } from "./playerMountStateInitialization.js";
import { registerConnectPlayerScreen, notifyConnectPlayerEvent } from "../../../integrations/connectPlayerHost.js";

export function createPlayerScreenMethods01() {
  const {
    PlayerController,
    shouldAllowNativePlaybackDuringStartupAudioGate,
    ASPECT_MODE_DEFINITIONS,
    ensureWebOsImageProxyReady,
    onWebOsImageProxyReady,
    streamRepository,
    PlayerSettingsStore,
    Environment,
    DirectDebridResolver,
    WebOsEngineFsResolver,
    TizenStreamingServerResolver,
    WebOsLunaService,
    TrackPreferencesStore,
    SubtitleDelayPreferencesStore,
    WEBOS_REMOTE_MKV_AUDIO_GATE_MAX_WAIT_MS,
    claimEngineFsPlayback,
    AUDIO_AMPLIFICATION_MIN_DB,
    AUDIO_AMPLIFICATION_MAX_DB,
    t,
    normalizeSubtitleRenderMode,
    resolveRouteContentLanguage,
    clamp,
    extractSubtitleLanguageSetting,
    supportsTvWebAudioAmplification,
    directPlaybackUrl,
    streamDirectPlaybackUrl
  } = internals;

  return {
    async mount(params = {}, navigationContext = {}) {
      // Android starts playback with only the decoder alive. On the web the
      // retained Home artwork and the plugin runtime keep JS workers parked,
      // and each plugin worker holds its QuickJS WASM until its idle TTL
      // expires, so hand that memory back before the TV allocates the video
      // buffer. Artwork the retained Home DOM is still painting stays valid.
      PluginRuntime.dropIdleWorkers();
      suspendIdleHomeArtworkWorkers();
      suspendIdleArtworkWorkers();
      PlayerController.currentPlaybackIsLive = false;
      // Android currentContentEndPercent(): the progress save reads this playback's credits marker.
      PlayerController.contentEndPercentResolver = (durationMs) => currentContentEndPercent(this.skipIntervals, durationMs);
      streamRepository.setLocalPluginSearchPaused(false);
      this.container = document.getElementById("player");
      this.container.style.display = "block";
      this.container.classList.toggle("player-platform-webos", Environment.isWebOS());
      const mountToken = Number(this.playerMountToken || 0) + 1;
      this.playerMountToken = mountToken;
      this.playerMountStartedAt = Date.now();
      this.shuffleNextCache = null;
      this.shuffleRemoteWatched = new Set();
      this.playerRouteActive = true;
      this.webOsClockLocaleInfo = null;
      this.webOsClockSettingsSubscription?.cancel?.();
      this.webOsClockSettingsSubscription = null;
      if (Environment.isWebOS() && WebOsLunaService.isAvailable()) {
        try {
          this.webOsClockSettingsSubscription = WebOsLunaService.subscribe("luna://com.webos.settingsservice", {
            method: "getSystemSettings",
            parameters: { keys: ["localeInfo"] },
            onSuccess: (result) => {
              if (!this.playerRouteActive || this.playerMountToken !== mountToken) {
                return;
              }
              const localeInfo = result?.settings?.localeInfo;
              if (!localeInfo || typeof localeInfo !== "object") {
                return;
              }
              this.webOsClockLocaleInfo = localeInfo;
              if (this.lastUiTickState) {
                this.lastUiTickState.clockMinuteKey = null;
                this.lastUiTickState.endsAtMinuteBucket = null;
              }
              this.updateUiTick();
            }
          });
        } catch (_) {
          this.webOsClockSettingsSubscription = null;
        }
      }
      this.params = params;
      // Connect playback (full product) runs in this Nuvio player screen. The
      // session marker is in memory only; state goes back to the receiver
      // through the bridge and remote keys use the normal player UI.
      this.connectPlayback = null;
      if (params?.connectPlayback && typeof params.connectPlayback === "object") {
        const sessionId = String(params.connectPlayback.sessionId || "").trim();
        const itemId = String(params.connectPlayback.itemId || "").trim();
        if (sessionId && itemId) {
          this.connectPlayback = {
            sessionId,
            itemId,
            trackRevision: 0,
            lastTickAt: 0,
            firstFrameSent: false,
            pauseOnStart: params.connectPlayback.playWhenReady === false,
            pauseApplied: false,
            closing: false
          };
          registerConnectPlayerScreen(this);
        }
      }
      this.streamLinkCacheProfileId = activeStreamLinkProfile();
      // Android: a link reopened from the reuse-last-link cache is fetched again after an error.
      this.linkCacheSourceUrl = params?.fromLinkCache ? String(params.streamUrl || "").trim() || null : null;
      this.linkRefreshAttemptedUrl = null;
      this.trackPreferenceContentId = this.getTrackPreferenceContentId();
      this.subtitleDelayPreferenceVideoId = this.getSubtitleDelayPreferenceVideoId();
      this.rememberedAudioTrackPreference = TrackPreferencesStore.getAudio(this.trackPreferenceContentId);
      this.rememberedSubtitleTrackPreference = TrackPreferencesStore.getSubtitle(this.trackPreferenceContentId);
      if (Environment.isWebOS()) {
        void PlayerController.refreshWebOsDeviceInfo?.();
      }
      this.contentLanguage = resolveRouteContentLanguage(params);
      this.externalFrameUrl = String(params.externalFrameUrl || "").trim();
      if (this.releaseImageProxyReadyListener) {
        this.releaseImageProxyReadyListener();
        this.releaseImageProxyReadyListener = null;
      }
      if (Environment.isWebOS()) {
        this.releaseImageProxyReadyListener = onWebOsImageProxyReady(() => {
          this.renderControlButtons();
          void this.preloadPlayerSourceLogos();
          this.scheduleSourceLogoRender();
        });
        void ensureWebOsImageProxyReady();
      }

      // TV players only scale the picture safely without zooming the element:
      // a zoom also enlarges or pushes off screen the cues the engine draws.
      // Samsung documents letter-box and full-screen only; LG offers web apps no
      // picture format at all (object-fit is ignored there).
      const platformAspectModes = Environment.isWebOS() ? ["ORIGINAL"] : Environment.isTizen() ? ["ORIGINAL", "STRETCH"] : null;
      this.aspectModes = ASPECT_MODE_DEFINITIONS.filter(
        (definition) => !platformAspectModes || platformAspectModes.includes(definition.id)
      ).map((definition) => ({
        ...definition,
        label: t(definition.labelKey, {}, definition.fallbackLabel)
      }));

      this.streamCandidates = this.normalizeStreamCandidates(Array.isArray(params.streamCandidates) ? params.streamCandidates : []);
      const preferredStreamId = String(params?.preferredStreamId || "").trim();
      const preferredStreamCandidate = preferredStreamId
        ? this.streamCandidates.find((stream) => String(stream?.id || "") === preferredStreamId) || null
        : null;
      const initialStreamCandidate = preferredStreamCandidate || this.selectBestStreamCandidate(this.streamCandidates);
      const initialStreamLocator = params.streamUrl || initialStreamCandidate?.url || initialStreamCandidate?.externalUrl || null;
      const initialStreamUrl = directPlaybackUrl(params.streamUrl) || streamDirectPlaybackUrl(initialStreamCandidate);
      // Android source fallback: only a source auto selection picked falls back.
      this.autoSelectedSourceKey = params?.autoPlayNav && initialStreamCandidate ? sourceFallbackKey(initialStreamCandidate) : null;
      this.sourceFallbackAttempts = 0;
      this.sourceFallbackTriedKeys = new Set();
      this.sourceFallbackInFlight = false;
      this.sourceFallbackExhausted = false;
      if (!this.streamCandidates.length && initialStreamLocator) {
        this.streamCandidates = this.normalizeStreamCandidates([
          {
            url: initialStreamLocator,
            title: "Current source",
            addonName: "Current",
            isSynthetic: true
          }
        ]);
      }

      this.currentStreamIndex = this.streamCandidates.findIndex(
        (stream) =>
          (preferredStreamCandidate && String(stream?.id || "") === String(preferredStreamCandidate.id || "")) ||
          stream.url === initialStreamLocator ||
          stream.externalUrl === initialStreamLocator ||
          (initialStreamUrl && streamDirectPlaybackUrl(stream) === initialStreamUrl)
      );
      if (this.currentStreamIndex < 0) {
        this.currentStreamIndex = 0;
      }
      this.initialFilenameStreamCandidate = this.streamCandidates[this.currentStreamIndex] || null;
      // Remember the stream that actually plays so the stream list can focus it on
      // the next visit. Only persist when the caller provided a real candidate list
      // (this skips trailers and synthetic single-url playback).
      if (Array.isArray(params.streamCandidates) && params.streamCandidates.length) {
        const playingStreamCandidate = this.streamCandidates[this.currentStreamIndex] || null;
        this.rememberSelectedStreamPreference(playingStreamCandidate);
      }
      this.activePlaybackSourceContext =
        this.getPlaybackSourceContext(
          preferredStreamCandidate || initialStreamCandidate || this.streamCandidates[this.currentStreamIndex] || null
        ) || this.normalizePlaybackSourceContext(params.playbackSourceContext || params.sourceContext || null);
      this.currentEngineFsStream = null;
      this.engineFsCleanupInFlight = new Set();

      initializePlayerMountState.call(this, params, initialStreamUrl);
      // Android PlayerDebugStatsOverlay: the HUD waits for the first frame on its own.
      this.syncPlayerStatsHud?.();
      const playerSettings = PlayerSettingsStore.get();
      // Text subtitles are drawn by the app with the chosen appearance, as on Android.
      this.subtitleRenderMode = "html";
      this.subtitleDelayMs = SubtitleDelayPreferencesStore.get(this.subtitleDelayPreferenceVideoId);
      this.subtitleStyleSettings = {
        ...playerSettings.subtitleStyle,
        preferredLanguage: extractSubtitleLanguageSetting(
          playerSettings.subtitleStyle?.preferredLanguage || playerSettings.subtitleLanguage || "off"
        ),
        secondaryPreferredLanguage: extractSubtitleLanguageSetting(
          playerSettings.subtitleStyle?.secondaryPreferredLanguage || playerSettings.secondarySubtitleLanguage || "off"
        )
      };
      this.audioAmplificationDb = clamp(
        Number(playerSettings.audioAmplificationDb || 0),
        AUDIO_AMPLIFICATION_MIN_DB,
        AUDIO_AMPLIFICATION_MAX_DB
      );
      this.persistAudioAmplification = Boolean(playerSettings.persistAudioAmplification);
      this.audioAmplificationAvailable =
        supportsTvWebAudioAmplification() && typeof (globalThis.AudioContext || globalThis.webkitAudioContext) === "function";
      this.audioContext = null;
      this.audioGainNode = null;
      this.audioMediaSource = null;

      this.renderPlayerUi();
      this.bindPlayerExitCleanup();
      if (!this.isExternalFrameMode()) {
        this.bindParty(navigationContext);
        this.loadPartyProfile();
      }
      this.pauseOverlayMeta = this.buildPauseOverlayMeta();
      if (!this.isExternalFrameMode()) {
        this.bindVideoEvents();
        this.bindMediaSessionHandlers();
        this.applyAudioAmplification();
        this.applySubtitlePresentationSettings();
        void this.fetchParentalGuide();
        void this.fetchSkipIntervals();
        void this.hydratePauseOverlayMeta();
        void loadPlayerShuffleWatched(this, mountToken);
        void this.loadPostPlayEpisodeMetadata(mountToken);
      }
      this.renderEpisodePanel();
      this.applyAspectMode({ showToast: false });
      if (!this.isExternalFrameMode()) {
        this.updateUiTick();
      }

      if (initialStreamUrl && !this.isExternalFrameMode()) {
        const sourceCandidate = this.getStreamCandidateByUrl(initialStreamUrl) || this.getCurrentStreamCandidate();
        this.activePlaybackUrl = initialStreamUrl;
        const awaitingStreamStartToken = Number(this.hdrAwaitingStreamStartToken || 0) + 1;
        this.hdrAwaitingStreamStartToken = awaitingStreamStartToken;
        this.hdrAwaitingStreamStart = "pending-bootstrap";
        let streamStartHandedOff = false;
        const clearAwaitingStreamStart = () => {
          if (this.hdrAwaitingStreamStartToken === awaitingStreamStartToken) {
            this.hdrAwaitingStreamStart = false;
          }
        };
        try {
          this.currentEngineFsStream = this.getEngineFsStateForStream(sourceCandidate);
          const prioritizeWebOsRemoteMkvPlayback =
            Environment.isWebOS() && !this.currentEngineFsStream && this.isCurrentSourceLikelyMkv(initialStreamUrl, sourceCandidate);
          const allowNativePlaybackDuringStartupAudioGate = shouldAllowNativePlaybackDuringStartupAudioGate({
            isHlsPlayback: this.isCurrentSourceLikelyHls(initialStreamUrl, sourceCandidate),
            isPrioritizedWebOsRemoteMkvPlayback: prioritizeWebOsRemoteMkvPlayback
          });
          if (prioritizeWebOsRemoteMkvPlayback) {
            // The probe must start only after webOS has accepted the media request,
            // but startup preference checks must already know discovery is pending.
            this.trackDiscoveryInProgress = true;
          }
          if (this.currentEngineFsStream) {
            this.engineFsPlaybackToken = claimEngineFsPlayback(this.currentEngineFsStream);
            this.releaseStartupAudioGate({ resume: false });
            this.startEngineFsKeepAlive(this.currentEngineFsStream);
          } else {
            this.engineFsPlaybackToken = "";
            this.enableStartupAudioGate({
              allowNativePlayback: allowNativePlaybackDuringStartupAudioGate,
              maxWaitMs: prioritizeWebOsRemoteMkvPlayback ? WEBOS_REMOTE_MKV_AUDIO_GATE_MAX_WAIT_MS : 0
            });
          }
          if (!this.currentEngineFsStream) {
            this.prefetchTizenEmbeddedAudioTracks(initialStreamUrl, sourceCandidate);
          }
          this.scheduleSourceStartupTimeout?.();
          const playbackContext = this.buildPlaybackContext(sourceCandidate);
          if (this.hdrAwaitingStreamStartToken === awaitingStreamStartToken) {
            this.hdrAwaitingStreamStart = "starting";
          }
          streamStartHandedOff = true;
          let playbackStartPromise;
          try {
            playbackStartPromise = this.startPlayerControllerPlayback(this.activePlaybackUrl, playbackContext, {
              mountToken,
              sourceCandidate
            });
          } catch (error) {
            clearAwaitingStreamStart();
            throw error;
          }
          Promise.resolve(playbackStartPromise).then(clearAwaitingStreamStart, clearAwaitingStreamStart);
          if (prioritizeWebOsRemoteMkvPlayback) {
            await playbackStartPromise;
            if (!this.isActiveMountToken(mountToken)) {
              return;
            }
          }
          if (prioritizeWebOsRemoteMkvPlayback) {
            this.loadManifestTrackDataForCurrentStream(this.activePlaybackUrl);
          } else {
            // The player must issue the first manifest request: some live
            // providers limit concurrent connections and reject a probe.
            const loadTrackDataAfterPlayback = () => {
              if (this.isActiveMountToken(mountToken) && this.activePlaybackUrl === initialStreamUrl) {
                this.loadManifestTrackDataForCurrentStream(this.activePlaybackUrl);
              }
            };
            void playbackStartPromise.then(loadTrackDataAfterPlayback, loadTrackDataAfterPlayback);
          }
          this.startTrackDiscoveryWindow({
            durationMs: prioritizeWebOsRemoteMkvPlayback ? WEBOS_REMOTE_MKV_AUDIO_GATE_MAX_WAIT_MS : 7000
          });
          this.schedulePlaybackStallGuard();
        } finally {
          if (!streamStartHandedOff) {
            clearAwaitingStreamStart();
          }
        }
      } else if (!this.isExternalFrameMode()) {
        const sourceCandidate = initialStreamCandidate || this.getCurrentStreamCandidate();
        if (
          sourceCandidate &&
          (canResolveMediaServerStream(sourceCandidate) ||
            DirectDebridResolver.canResolveStream(sourceCandidate) ||
            WebOsEngineFsResolver.canResolveStream(sourceCandidate) ||
            TizenStreamingServerResolver.canResolveStream(sourceCandidate))
        ) {
          void this.playStreamCandidate(sourceCandidate, {
            preservePendingRestore: true,
            mountToken
          });
        }
      }

      if (!this.isExternalFrameMode()) {
        this.loadSubtitles();
        this.syncTrackState();
        this.tickTimer = setInterval(() => this.requestUiTick(), 1000);
        this.startSkipIntervalCheckTimer();
        this.endedHandler = () => {
          if (this.connectPlayback) {
            this.connectPlaybackNotify?.("ended", { state: "ended" });
            return;
          }
          if (PlayerController.isLivePlaybackItemType?.()) {
            return;
          }
          this.handlePlaybackEnded();
        };
        PlayerController.video?.addEventListener("ended", this.endedHandler);
        this.setControlsVisible(true, { focus: true });
      } else {
        this.loadingVisible = false;
        this.updateLoadingVisibility();
        this.setControlsVisible(false);
      }
    },
    connectPlaybackStatePayload() {
      const paused = Boolean(this.getPlaybackControlPaused?.());
      const positionMs = Math.max(0, Math.round(Number(this.getPlaybackCurrentSeconds?.() || 0) * 1000));
      const durationMs = Math.max(0, Math.round(Number(this.getPlaybackDurationSeconds?.() || 0) * 1000));
      return {
        state: paused ? "paused" : "playing",
        positionMs,
        durationMs: durationMs > 0 ? durationMs : null,
        seekable: !this.isLivePlayback?.() || durationMs > 5000
      };
    },
    connectPlaybackTracksPayload() {
      const audio = [];
      const audioEntries = typeof this.getAudioEntries === "function" ? this.getAudioEntries() : [];
      (audioEntries || []).forEach((entry, index) => {
        if (!entry) return;
        audio.push({
          id: `audio-${index}`,
          label: String(entry.label || entry.track?.language || entry.track?.name || `Audio ${index + 1}`).slice(0, 80),
          active: Boolean(entry.selected)
        });
      });
      const subtitles = [];
      const options = typeof this.collectSubtitleOptionItems === "function" ? this.collectSubtitleOptionItems() : [];
      (options || []).forEach((option, index) => {
        if (!option) return;
        const isOff = option.id === "subtitle-off" || option.sourceType === "off";
        subtitles.push({
          id: isOff ? "s-0" : `sub-${index}`,
          label: String(option.title || option.languageLabel || (isOff ? "Off" : `Subtitle ${index}`)).slice(0, 80),
          active: Boolean(option.selected),
          ...(isOff ? { off: true } : {})
        });
      });
      if (!subtitles.some((track) => track.off)) {
        subtitles.unshift({
          id: "s-0",
          label: "Off",
          active: !subtitles.some((track) => track.active),
          off: true
        });
      }
      const activeAudio = audio.find((track) => track.active) || null;
      const activeSubtitle = subtitles.find((track) => track.active && !track.off) || null;
      const session = this.connectPlayback;
      const trackRevision = Number(session?.trackRevision || 0) + 1;
      if (session) {
        session.trackRevision = trackRevision;
        session.audioTrackId = activeAudio ? activeAudio.id : null;
        session.subtitleTrackId = activeSubtitle ? activeSubtitle.id : null;
      }
      return {
        tracks: { audio, subtitles },
        trackRevision,
        audioTrackId: activeAudio ? activeAudio.id : null,
        subtitleTrackId: activeSubtitle ? activeSubtitle.id : null
      };
    },
    connectPlaybackNotify(type, data = {}) {
      const session = this.connectPlayback;
      if (!session || session.closing) return;
      if (type === "tick") {
        const nowMs = Date.now();
        if (nowMs - Number(session.lastTickAt || 0) < 1000) return;
        session.lastTickAt = nowMs;
      }
      let eventType = type;
      if (type === "playing" && !session.firstFrameSent) {
        session.firstFrameSent = true;
        eventType = "firstFrame";
      }
      notifyConnectPlayerEvent(this, eventType, { ...this.connectPlaybackStatePayload(), ...data });
      if (
        session.pauseOnStart &&
        !session.pauseApplied &&
        (eventType === "firstFrame" || eventType === "playing") &&
        !this.getPlaybackControlPaused?.()
      ) {
        session.pauseApplied = true;
        this.togglePauseLocally?.({ focusControls: false });
      }
    },
    connectPlaybackExit(reason = "stopped", options = {}) {
      const session = this.connectPlayback;
      if (!session || session.closing) return;
      session.closing = true;
      const win = globalThis;
      const receiver = win && win.NuvioConnect ? win.NuvioConnect.receiver : null;
      const finish = () => {
        try {
          win.location.href = "index.html";
        } catch (_) {}
      };
      let stopPromise = null;
      if (!options.fromReceiver && !options.fromHost && receiver && typeof receiver.stopPlayback === "function") {
        try {
          stopPromise = Promise.resolve(receiver.stopPlayback());
        } catch (_) {
          stopPromise = null;
        }
      }
      if (stopPromise && typeof stopPromise.finally === "function") {
        stopPromise.catch(() => {}).finally(() => win.setTimeout(finish, 60));
        win.setTimeout(finish, 1600);
        return;
      }
      win.setTimeout(finish, 60);
    },
    async connectPlaybackControl(action, args = {}) {
      if (!this.connectPlayback) {
        return { status: "failed", error: { code: "STALE_STATE", message: "Nothing is playing on the TV." } };
      }
      if (action === "setPlaying") {
        const want = args.playing === true;
        const paused = Boolean(this.getPlaybackControlPaused?.());
        if (want === paused) {
          this.togglePauseLocally({ focusControls: false });
        }
        const state = want ? "playing" : "paused";
        this.connectPlaybackNotify(state, { state });
        return { status: "applied", result: { playing: want, state } };
      }
      if (action === "seekTo") {
        if (this.isLivePlayback?.()) {
          return { status: "rejected", error: { code: "NOT_ALLOWED", message: "This live stream cannot seek." } };
        }
        const targetMs = Math.max(0, Math.round(Number(args.positionMs) || 0));
        const didSeek = this.seekPlaybackSeconds(targetMs / 1000);
        if (!didSeek) {
          return { status: "rejected", error: { code: "NOT_ALLOWED", message: "This stream cannot seek." } };
        }
        return { status: "applied", result: { positionMs: targetMs } };
      }
      if (action === "goLive") {
        if (!this.isLivePlayback?.()) {
          return { status: "rejected", error: { code: "NOT_ALLOWED", message: "This item is not live." } };
        }
        const durationSeconds = Number(this.getPlaybackDurationSeconds?.() || 0);
        if (durationSeconds > 0) {
          this.seekPlaybackSeconds(Math.max(0, durationSeconds - 1));
        }
        return { status: "applied", result: { live: true } };
      }
      if (action === "showInfo") {
        this.showStreamInfo?.();
        return { status: "applied", result: { visible: true, info: null } };
      }
      if (action === "dismissInfo") {
        this.closeStreamInfo?.({ restore: false });
        return { status: "applied", result: { visible: false } };
      }
      if (action === "setAudioTrack") {
        return this.connectPlaybackSetAudioTrack(args.trackId);
      }
      if (action === "setSubtitleTrack") {
        return this.connectPlaybackSetSubtitleTrack(args.trackId);
      }
      if (action === "refreshDescriptor") {
        return this.connectPlaybackRefresh(args);
      }
      if (action === "stop") {
        this.connectPlaybackExit("stopped", { fromReceiver: true });
        return { status: "applied", result: { stopped: true } };
      }
      return { status: "failed", error: { code: "INVALID_REQUEST", message: "This TV does not support that action." } };
    },
    connectPlaybackSetAudioTrack(trackId) {
      const entries = typeof this.getAudioEntries === "function" ? this.getAudioEntries() : [];
      const index = (entries || []).findIndex(
        (entry, position) => `audio-${position}` === String(trackId || "") || (entry && entry.id === trackId)
      );
      if (index < 0) {
        return { status: "rejected", error: { code: "STALE_STATE", message: "That audio track is not available." } };
      }
      const entry = entries[index];
      if (entry && entry.supported === false) {
        return { status: "rejected", error: { code: "NOT_ALLOWED", message: "This audio track is not supported on this TV." } };
      }
      this.applyAudioTrack(index, { rememberSelection: true });
      const payload = this.connectPlaybackTracksPayload();
      this.connectPlaybackNotify("trackChanged", payload);
      return {
        status: "applied",
        result: {
          audioTrackId: payload.audioTrackId,
          trackRevision: payload.trackRevision,
          audioTracks: payload.tracks.audio
        }
      };
    },
    connectPlaybackSetSubtitleTrack(trackId) {
      const options = typeof this.collectSubtitleOptionItems === "function" ? this.collectSubtitleOptionItems() : [];
      const wanted = trackId === null || trackId === undefined || trackId === "" ? "s-0" : String(trackId);
      const option = (options || []).find((entry, index) => {
        const isOff = entry && (entry.id === "subtitle-off" || entry.sourceType === "off");
        return (isOff ? "s-0" : `sub-${index}`) === wanted;
      });
      if (!option) {
        return { status: "rejected", error: { code: "STALE_STATE", message: "That subtitle track is not available." } };
      }
      if (option.id === "subtitle-off" || option.sourceType === "off") {
        this.applySubtitleEntry(option.entry);
      } else {
        this.selectSubtitleOption(option, { focusOptions: false });
      }
      const payload = this.connectPlaybackTracksPayload();
      this.connectPlaybackNotify("trackChanged", payload);
      return {
        status: "applied",
        result: {
          subtitleTrackId: payload.subtitleTrackId,
          trackRevision: payload.trackRevision,
          subtitles: payload.tracks.subtitles
        }
      };
    },
    async connectPlaybackRefresh(args = {}) {
      const descriptor = args && args.descriptor && typeof args.descriptor === "object" ? args.descriptor : null;
      const url = descriptor && typeof descriptor.url === "string" ? descriptor.url.trim() : "";
      if (!/^https:\/\//i.test(url)) {
        return { status: "failed", error: { code: "UNSUPPORTED_MEDIA", message: "The stream link is not valid." } };
      }
      const candidate = this.getCurrentStreamCandidate?.() || null;
      const headers = descriptor.headers && typeof descriptor.headers === "object" ? { ...descriptor.headers } : null;
      if (candidate) {
        candidate.url = url;
        if (headers) {
          candidate.behaviorHints = { ...(candidate.behaviorHints || {}), proxyHeaders: { request: headers } };
          candidate.raw = { ...(candidate.raw || {}), behaviorHints: candidate.behaviorHints };
        }
      }
      const currentSeconds = Number(this.getPlaybackCurrentSeconds?.() || 0);
      const wasPaused = Boolean(this.getPlaybackControlPaused?.());
      this.activePlaybackUrl = url;
      this.pendingPlaybackRestore =
        currentSeconds > 0.5
          ? { timeSeconds: currentSeconds, paused: wasPaused, attempts: 0, lastAttemptAt: 0 }
          : null;
      try {
        const started = this.startPlayerControllerPlayback(
          url,
          typeof this.buildPlaybackContext === "function" ? this.buildPlaybackContext(candidate) : {},
          { mountToken: this.playerMountToken, sourceCandidate: candidate }
        );
        Promise.resolve(started).catch(() => {});
      } catch (_) {
        return { status: "failed", error: { code: "UNAVAILABLE", message: "The TV could not refresh the stream." } };
      }
      return { status: "applied", result: { refreshed: true } };
    }
  };
}
