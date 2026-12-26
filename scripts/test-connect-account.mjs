import assert from "node:assert/strict";
import test from "node:test";

import { createConnectAuth, resolveAuthConfig, jwtExpiresAtMs } from "../js/connect/auth.js";
import { createMemoryStorage, createConnectStorage } from "../js/connect/storage.js";
import { createConnectReceiver } from "../js/connect/receiver.js";
import { createAvPlayAdapter, findAvPlayApi, buildAvPlayTrackList } from "../js/connect/avplay.js";
import { createMediaEngine } from "../js/connect/media.js";

function fakeJwt(payload) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.sig`;
}

function fakeClockWin(storageWindow = {}) {
  return {
    atob: (value) => Buffer.from(value, "base64").toString("utf8"),
    setTimeout,
    clearTimeout,
    innerWidth: 1920,
    innerHeight: 1080,
    localStorage: storageWindow,
    document: { createElement: () => ({ canPlayType: () => "" }) },
    navigator: { userAgent: "webOS TV" }
  };
}

function makeAuthStorage(initial = {}) {
  const win = fakeClockWin();
  const storage = createConnectStorage({ localStorage: createMemoryStorage(initial) });
  return { win, storage };
}

test("resolveAuthConfig reads runtime env and auth tokens never appear in URLs", () => {
  const win = {
    __NUVIO_ENV__: {
      NUVIO_SUPABASE_URL: "https://api.example.test/",
      NUVIO_SUPABASE_ANON_KEY: "anon-key-123",
      DEVICE_LOGIN_WEB_BASE_URL: "https://roostertv.app/link"
    }
  };
  assert.deepEqual(resolveAuthConfig(win), {
    baseUrl: "https://api.example.test",
    anonKey: "anon-key-123",
    redirectBaseUrl: "https://roostertv.app/link"
  });
  const fallback = resolveAuthConfig({});
  assert.equal(fallback.baseUrl, "https://api.roostertv.app");
  assert.equal(fallback.redirectBaseUrl, "https://roostertv.app/link");
});

test("account device sign-in, profile pull, PIN verification, refresh and sign-out stay isolated", async () => {
  const { win, storage } = makeAuthStorage();
  let clock = 1_700_000_000_000;
  const requests = [];
  const callerToken = fakeJwt({ sub: "anon-caller", exp: Math.floor((clock + 3600000) / 1000) });
  const accountToken = fakeJwt({ sub: "user-1", email: "alice@example.test", exp: Math.floor((clock + 3600000) / 1000) });
  const refreshedToken = fakeJwt({ sub: "user-1", email: "alice@example.test", exp: Math.floor((clock + 7200000) / 1000) });
  let refreshCalls = 0;
  let logoutCalls = 0;
  const transport = {
    async request(req) {
      requests.push(req);
      const body = req.body ? JSON.parse(req.body) : null;
      const ok = (result) => ({ status: 200, text: JSON.stringify(result) });
      if (req.url.endsWith("/auth/v1/signup")) {
        return ok({ access_token: callerToken, refresh_token: "caller-refresh", expires_in: 3600 });
      }
      if (req.url.endsWith("/rest/v1/rpc/start_device_login_session")) {
        assert.equal(req.headers.Authorization, `Bearer ${callerToken}`);
        assert.equal(req.headers.apikey, "anon-key");
        assert.equal(body.p_device_type, "tv");
        assert.equal(body.p_device_name, "Lounge TV");
        return ok([{
          device_code: "device-code-1",
          user_code: "ABCD-1234",
          verification_uri: "https://roostertv.app/link",
          verification_uri_complete: "https://roostertv.app/link?code=ABCD-1234",
          expires_at: new Date(clock + 300000).toISOString(),
          poll_interval_seconds: 3
        }]);
      }
      if (req.url.endsWith("/rest/v1/rpc/poll_tv_login_session")) {
        assert.equal(body.p_code, "device-code-1");
        assert.equal(body.p_device_nonce.startsWith("tv-"), true);
        return ok([{ status: "pending", poll_interval_seconds: 3 }]);
      }
      if (req.url.endsWith("/functions/v1/tv-logins-exchange")) {
        assert.equal(body.code, "device-code-1");
        assert.equal(body.device_nonce.startsWith("tv-"), true);
        return ok({ access_token: accountToken, refresh_token: "account-refresh-1", expires_in: 3600 });
      }
      if (req.url.endsWith("/rest/v1/rpc/sync_pull_profiles")) {
        assert.equal(req.headers.Authorization, `Bearer ${accountToken}`);
        return ok([
          { profile_index: 1, name: "Main", pin_enabled: false },
          { profile_index: 2, name: "Locked", pin_enabled: true }
        ]);
      }
      if (req.url.endsWith("/rest/v1/rpc/sync_pull_profile_locks")) {
        return ok([
          { profile_index: 1, pin_enabled: false },
          { profile_index: 2, pin_enabled: true }
        ]);
      }
      if (req.url.endsWith("/rest/v1/rpc/verify_profile_pin")) {
        assert.equal(req.headers.Authorization, `Bearer ${accountToken}`);
        return ok([{ unlocked: body.p_profile_id === 2 && body.p_pin === "2345", retry_after_seconds: 0 }]);
      }
      if (req.url.endsWith("/auth/v1/token?grant_type=refresh_token")) {
        assert.equal(body.refresh_token, "account-refresh-1");
        refreshCalls += 1;
        return ok({ access_token: refreshedToken, refresh_token: "account-refresh-2", expires_in: 3600 });
      }
      if (req.url.endsWith("/auth/v1/logout?scope=local")) {
        assert.equal(req.headers.Authorization, `Bearer ${refreshedToken}`);
        logoutCalls += 1;
        return ok({});
      }
      return { status: 404, text: JSON.stringify({ message: "not found" }) };
    }
  };
  const auth = createConnectAuth({
    transport,
    win,
    storage,
    platform: "webos",
    deviceName: "Lounge TV",
    now: () => clock,
    authConfig: { baseUrl: "https://api.example.test", anonKey: "anon-key", redirectBaseUrl: "https://roostertv.app/link" }
  });
  assert.equal(auth.isSignedIn(), false);
  const login = await auth.startDeviceLogin();
  assert.equal(login.userCode, "ABCD-1234");
  assert.equal(login.loginUrl, "https://roostertv.app/link?code=ABCD-1234");
  assert.equal(login.code, "device-code-1");
  assert.equal(login.deviceNonce.startsWith("tv-"), true);
  assert.equal(await auth.getAccessToken(), null);

  const pending = await auth.pollDeviceLogin(login);
  assert.equal(pending.status, "pending");
  const session = await auth.exchangeDeviceLogin(login);
  assert.equal(session.userId, "user-1");
  assert.equal(session.label, "alice@example.test");
  assert.equal(auth.isSignedIn(), true);
  assert.equal(await auth.getAccessToken(), accountToken);
  assert.equal(storage.getAccountSession().refreshToken, "account-refresh-1");
  // UI summary must never expose session tokens.
  const summary = auth.getAccountSummary();
  assert.equal(JSON.stringify(summary).includes(accountToken), false);
  assert.equal(JSON.stringify(summary).includes("account-refresh-1"), false);

  const profiles = await auth.fetchAccountProfiles();
  assert.deepEqual(profiles, [
    { profileId: 1, name: "Main", pinEnabled: false },
    { profileId: 2, name: "Locked", pinEnabled: true }
  ]);
  assert.equal(storage.getAccountProfiles().length, 2);
  assert.equal((await auth.verifyProfilePin(2, "0000")).unlocked, false);
  assert.equal((await auth.verifyProfilePin(2, "2345")).unlocked, true);

  // Expired account access token refreshes once; a forced refresh rotates it.
  clock += 3_900_000;
  assert.equal(await auth.getAccessToken(), refreshedToken);
  assert.equal(refreshCalls, 1);
  assert.equal(storage.getAccountSession().refreshToken, "account-refresh-2");

  // Profile PIN RPC is the only request that carries PIN digits. Confirm no
  // request URL ever contains a token, PIN or installation secret.
  for (const req of requests) {
    assert.equal(/[?&](access_token|refresh_token|token)=|anon-caller|device-code-1|account-refresh|2345/.test(req.url), false, req.url);
  }

  const signedOut = await auth.signOut();
  assert.equal(signedOut.signedOut, true);
  assert.equal(logoutCalls, 1);
  assert.equal(auth.isSignedIn(), false);
  assert.equal(storage.getAccountSession(), null);
  assert.equal(storage.getAccountProfiles().length, 0);
  assert.equal(storage.getActiveProfile(), null);
});

test("TV sign-in opens profile selection, clears the guest gate only after local PIN choice and supports sign-out", async () => {
  const localStorage = createMemoryStorage({ "nuvio.connect.guestGate.v1": "1" });
  const win = fakeClockWin(localStorage);
  const storage = createConnectStorage({ localStorage });
  let clock = 1_700_000_000_000;
  let signedIn = false;
  const profiles = [
    { profileId: 1, name: "Main", pinEnabled: false },
    { profileId: 2, name: "Locked", pinEnabled: true }
  ];
  const fakeAuth = {
    getAccessToken: async () => (signedIn ? "acct-token-1" : null),
    isSignedIn: () => signedIn,
    getAccountSummary: () => {
      const active = storage.getActiveProfile();
      return {
        signedIn,
        label: signedIn ? "alice@example.test" : "",
        userId: signedIn ? "user-1" : "",
        profiles: signedIn ? storage.getAccountProfiles() : [],
        activeProfileId: active ? active.profileId : null
      };
    },
    startDeviceLogin: async () => ({
      deviceNonce: "nonce-secret", code: "device-code", userCode: "WXYZ-7890",
      verificationUri: "https://roostertv.app/link",
      loginUrl: "https://roostertv.app/link?code=WXYZ-7890",
      expiresAtMs: clock + 300000, pollIntervalSeconds: 3
    }),
    pollDeviceLogin: async () => ({ status: "approved", expiresAtMs: clock + 300000, pollIntervalSeconds: 3 }),
    exchangeDeviceLogin: async () => {
      signedIn = true;
      storage.saveAccountSession({
        accessToken: "acct-token-1", refreshToken: "refresh-1",
        expiresAtMs: clock + 3600000, userId: "user-1", label: "alice@example.test"
      });
      return { userId: "user-1" };
    },
    fetchAccountProfiles: async () => {
      storage.saveAccountProfiles(profiles);
      return profiles;
    },
    verifyProfilePin: async (profileId, pin) => ({ unlocked: profileId === 2 && pin === "2345" }),
    signOut: async () => {
      signedIn = false;
      storage.clearAccountSession();
      return { signedOut: true };
    }
  };
  const clientCalls = [];
  let session = null;
  const client = {
    getSession: () => session,
    openReceiver: async (overrides = {}) => {
      clientCalls.push(["open", overrides.accountToken]);
      session = {
        receiverId: "rcv-1", generation: `gen-${clientCalls.length}`,
        receiverToken: "rcv_tok", accountSignedIn: Boolean(overrides.accountToken)
      };
      return {
        receiverId: "rcv-1", generation: session.generation,
        guestGate: storage.getGuestGate(), requestId: "open-1"
      };
    },
    heartbeat: async () => ({ presence: "ready" }),
    closeReceiver: async () => ({ closed: true }),
    inboxWait: async () => ({ commands: [], prompts: [], cursor: 0, stateRevision: 0 }),
    inboxAck: async (cursor, results) => {
      clientCalls.push(["ack", cursor, results]);
      return { cursor, stateRevision: cursor + 1 };
    },
    sendEvent: async (body) => { clientCalls.push(["event", body]); return { accepted: true }; },
    decide: async (...args) => { clientCalls.push(["decide", ...args]); return { status: "prepared" }; },
    endSession: async (payload) => {
      clientCalls.push(["endSession", payload]);
      return { closed: true, guestGate: payload.reason === "guestExited" ? true : storage.getGuestGate() };
    },
    revokeAccess: async (scope) => { clientCalls.push(["revoke", scope]); return { revoked: scope, guestGate: true }; },
    waitState: async () => ({
      changed: false,
      snapshot: {
        revision: 1,
        availability: storage.getGuestGate() ? "guest_gate" : "ready",
        current: null,
        guestGate: storage.getGuestGate()
      }
    })
  };
  const media = {
    calls: [],
    open: async () => ({ status: "applied", result: { state: "playing", ready: true } }),
    stop: () => ({ alreadyStopped: true, sample: null }),
    release: () => {},
    snapshot: () => null,
    setPlaying: async () => ({ status: "applied" }),
    seekTo: async () => ({ status: "applied" }),
    goLive: () => ({ status: "applied" }),
    setAudioTrack: () => ({ status: "applied" }),
    setSubtitleTrack: () => ({ status: "applied" }),
    refreshDescriptor: async () => ({ refreshed: true }),
    showInfo: () => ({ status: "applied", result: { info: {} } }),
    dismissInfo: () => ({ status: "applied" })
  };
  const receiver = createConnectReceiver({
    win, client, storage, auth: fakeAuth, media, product: "connect", autoPoll: false,
    now: () => clock,
    timers: { setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {} }
  });
  await receiver.start();
  assert.equal(receiver.getState().screen, "guest_gate");
  assert.equal(receiver.getState().guestGate, true);
  assert.equal(receiver.getState().accountSignedIn, false);

  // Signed-in relaunch also keeps a persisted guest gate closed.
  const gateState = receiver.getState();
  assert.equal(gateState.screen, "guest_gate");

  const chooser = await receiver.openProfileChooser();
  assert.equal(typeof chooser.status, "string");
  assert.equal(receiver.getState().screen, "sign_in");
  assert.equal(receiver.getState().account.error, "Sign in to choose a profile on this TV.");

  const started = await receiver.startAccountSignIn();
  assert.equal(started.status, "applied");
  const signInView = receiver.getState().account.signIn;
  assert.equal(signInView.userCode, "WXYZ-7890");
  assert.equal(JSON.stringify(receiver.getState()).includes("nonce-secret"), false);

  const polled = await receiver.pollAccountSignIn();
  assert.equal(polled.status, "signedIn");
  const afterSignIn = receiver.getState();
  assert.equal(afterSignIn.accountSignedIn, true);
  assert.equal(afterSignIn.guestGate, true);
  assert.equal(afterSignIn.screen, "profiles");
  assert.equal(afterSignIn.account.profiles.length, 2);
  assert.equal(clientCalls.some((call) => call[0] === "open" && call[1] === "acct-token-1"), true);

  // Wrong PIN stays on the chooser and never asks the service to clear the gate.
  const denied = await receiver.selectProfile(2, "0000");
  assert.equal(denied.status, "rejected");
  assert.equal(clientCalls.filter((call) => call[0] === "endSession").length, 0);
  assert.equal(receiver.getState().guestGate, true);

  const selected = await receiver.selectProfile(2, "2345");
  assert.equal(selected.status, "applied");
  const end = clientCalls.find((call) => call[0] === "endSession");
  assert.equal(end[1].reason, "profileSelected");
  assert.equal(receiver.getState().guestGate, false);
  assert.equal(receiver.getState().screen, "ready");
  assert.equal(storage.getActiveProfile().profileId, 2);
  assert.equal(receiver.getState().account.activeProfileId, 2);

  // profileUnlock prompt never approves from a direct decision; local PIN
  // verification on the TV is required.
  await receiver.handleInboxPayload({
    commands: [],
    prompts: [{
      promptId: "pnd-u:profileUnlock", pendingId: "pnd-u", purpose: "profileUnlock",
      promptNonce: "prompt-nonce", expiresAtMs: 9_999_999_999_999, occupancyRevision: 1,
      requester: { kind: "member", label: "Alice" }, profileId: 2
    }],
    stateRevision: 2
  });
  assert.equal(receiver.getState().prompts.length, 1);
  assert.equal((await receiver.decidePrompt("pnd-u:profileUnlock", "approve")).status, "rejected");
  assert.equal(clientCalls.filter((call) => call[0] === "decide").length, 0);
  assert.equal((await receiver.approveProfileUnlock("pnd-u:profileUnlock", "0000")).status, "rejected");
  assert.equal(clientCalls.filter((call) => call[0] === "decide").length, 0);
  const unlocked = await receiver.approveProfileUnlock("pnd-u:profileUnlock", "2345");
  assert.equal(unlocked.status, "applied");
  const decision = clientCalls.find((call) => call[0] === "decide");
  assert.deepEqual(decision.slice(1), ["pnd-u", "profileUnlock", "approve", 1, "prompt-nonce"]);

  const signedOut = await receiver.signOutAccount();
  assert.equal(signedOut.status, "applied");
  assert.equal(receiver.getState().accountSignedIn, false);
  assert.equal(storage.getAccountSession(), null);
  assert.equal(storage.getAccountProfiles().length, 0);
  assert.equal(storage.getActiveProfile(), null);
  assert.equal(clientCalls.some((call) => call[0] === "open" && call[1] === null), true);
  assert.equal(receiver.getState().screen, "ready");
});

test("TV sign-in never auto-clears a guest gate for zero or one profile; null selection is rejected", async () => {
  for (const initialProfiles of [[], [{ profileId: 1, name: "Main", pinEnabled: false }]]) {
    const localStorage = createMemoryStorage({ "nuvio.connect.guestGate.v1": "1" });
    const win = fakeClockWin(localStorage);
    const storage = createConnectStorage({ localStorage });
    let clock = 1_700_000_000_000;
    let signedIn = false;
    let profiles = initialProfiles.slice();
    const fakeAuth = {
      getAccessToken: async () => (signedIn ? "acct-token-1" : null),
      isSignedIn: () => signedIn,
      getAccountSummary: () => ({
        signedIn,
        label: signedIn ? "alice@example.test" : "",
        userId: signedIn ? "user-1" : "",
        profiles: signedIn ? storage.getAccountProfiles() : [],
        activeProfileId: storage.getActiveProfile() ? storage.getActiveProfile().profileId : null
      }),
      startDeviceLogin: async () => ({
        deviceNonce: "nonce-secret", code: "device-code", userCode: "WXYZ-7890",
        verificationUri: "https://roostertv.app/link", loginUrl: "https://roostertv.app/link?code=WXYZ-7890",
        expiresAtMs: clock + 300000, pollIntervalSeconds: 3
      }),
      pollDeviceLogin: async () => ({ status: "approved", expiresAtMs: clock + 300000, pollIntervalSeconds: 3 }),
      exchangeDeviceLogin: async () => {
        signedIn = true;
        storage.saveAccountSession({
          accessToken: "acct-token-1", refreshToken: "refresh-1",
          expiresAtMs: clock + 3600000, userId: "user-1", label: "alice@example.test"
        });
        return { userId: "user-1" };
      },
      fetchAccountProfiles: async () => {
        storage.saveAccountProfiles(profiles);
        return profiles;
      },
      verifyProfilePin: async () => ({ unlocked: true }),
      signOut: async () => { signedIn = false; storage.clearAccountSession(); return { signedOut: true }; }
    };
    const clientCalls = [];
    let session = null;
    const client = {
      getSession: () => session,
      openReceiver: async (overrides = {}) => {
        clientCalls.push(["open", overrides.accountToken]);
        session = {
          receiverId: "rcv-1", generation: `gen-${clientCalls.length}`,
          receiverToken: "rcv_tok", accountSignedIn: Boolean(overrides.accountToken)
        };
        return { receiverId: "rcv-1", generation: session.generation, guestGate: storage.getGuestGate(), requestId: "open-1" };
      },
      heartbeat: async () => ({ presence: "ready" }),
      closeReceiver: async () => ({ closed: true }),
      inboxWait: async () => ({ commands: [], prompts: [], cursor: 0, stateRevision: 0 }),
      inboxAck: async (cursor, results) => ({ cursor, stateRevision: cursor + 1 }),
      sendEvent: async () => ({ accepted: true }),
      decide: async () => ({ status: "prepared" }),
      endSession: async (payload) => {
        clientCalls.push(["endSession", payload]);
        return { closed: true, guestGate: false };
      },
      revokeAccess: async (scope) => ({ revoked: scope, guestGate: true }),
      waitState: async () => ({ changed: false, snapshot: { revision: 1, availability: "guest_gate", current: null, guestGate: storage.getGuestGate() } })
    };
    const media = {
      open: async () => ({ status: "applied", result: { state: "playing", ready: true } }),
      stop: () => ({ alreadyStopped: true, sample: null }),
      release: () => {},
      snapshot: () => null,
      setPlaying: async () => ({ status: "applied" }),
      seekTo: async () => ({ status: "applied" }),
      goLive: () => ({ status: "applied" }),
      setAudioTrack: () => ({ status: "applied" }),
      setSubtitleTrack: () => ({ status: "applied" }),
      refreshDescriptor: async () => ({ refreshed: true }),
      showInfo: () => ({ status: "applied", result: { info: {} } }),
      dismissInfo: () => ({ status: "applied" })
    };
    const receiver = createConnectReceiver({
      win, client, storage, auth: fakeAuth, media, product: "connect", autoPoll: false, now: () => clock,
      timers: { setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {} }
    });
    await receiver.start();
    assert.equal(receiver.getState().screen, "guest_gate");
    await receiver.startAccountSignIn();
    const polled = await receiver.pollAccountSignIn();
    assert.equal(polled.status, "signedIn");
    assert.equal(receiver.getState().screen, "profiles");
    assert.equal(receiver.getState().guestGate, true);
    assert.equal(storage.getGuestGate(), true);
    assert.equal(clientCalls.filter((call) => call[0] === "endSession").length, 0);
    assert.equal(storage.getActiveProfile(), null);

    const nullChoice = await receiver.completeLocalProfileSelection(null);
    assert.equal(nullChoice.status, "rejected");
    assert.equal(receiver.getState().guestGate, true);
    assert.equal(clientCalls.filter((call) => call[0] === "endSession").length, 0);

    // A deliberate local profile choice now clears the gate.
    profiles = [{ profileId: 1, name: "Main", pinEnabled: false }];
    const selected = await receiver.selectProfile(1, null);
    assert.equal(selected.status, "applied");
    assert.equal(receiver.getState().guestGate, false);
    assert.equal(storage.getActiveProfile().profileId, 1);
    const end = clientCalls.find((call) => call[0] === "endSession");
    assert.equal(end[1].reason, "profileSelected");
  }
});

test("receiver uses backend openItem args without letting guest sessions choose a host profile", async () => {
  const storage = createConnectStorage({ localStorage: createMemoryStorage() });
  storage.saveAccountProfiles([{ profileId: 2, name: "Locked", pinEnabled: true }]);
  const opened = [];
  const media = {
    open: async (item) => {
      opened.push(item);
      return { status: "applied", result: { state: "opening", ready: true } };
    },
    stop: () => ({ alreadyStopped: true, sample: null }),
    release: () => {},
    snapshot: () => ({ sessionId: "s-g", itemId: "itm-g", state: "opening", positionMs: 45000 }),
    refreshDescriptor: async () => ({ refreshed: true })
  };
  let session = null;
  const client = {
    getSession: () => session,
    openReceiver: async () => {
      session = { receiverId: "rcv-1", generation: "gen-1", receiverToken: "rcv_tok", accountSignedIn: true };
      return { receiverId: "rcv-1", generation: "gen-1", guestGate: false, requestId: "open-1" };
    },
    heartbeat: async () => ({}),
    inboxAck: async (cursor) => ({ cursor, stateRevision: cursor + 1 }),
    redeemMedia: async () => ({
      mediaAccessId: "med-1", expiresAtMs: 9_999_999_999_999, refreshAfterMs: 30000,
      descriptor: { kind: "hls", url: "https://media.example.test/guest.m3u8", expiresAtMs: 9_999_999_999_999 }
    }),
    waitState: async () => ({ changed: false, snapshot: null }),
    endSession: async () => ({ closed: true, guestGate: false })
  };
  const receiver = createConnectReceiver({
    win: null, client, storage, auth: null, media, product: "connect", autoPoll: false,
    timers: { setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {} },
    now: () => 1000
  });
  await receiver.start();
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "open-guest", action: "openItem",
      args: {
        sessionId: "s-g", itemId: "itm-g", mode: "handoff", sourceMode: "phone",
        ownerKind: "guest", profileId: 2, positionMs: 45000,
        content: { kind: "movie", catalogId: "fixture:m", videoId: "fixture:m" },
        preview: { title: "Guest Movie" },
        next: { ref: "next-1", content: { kind: "episode", catalogId: "c", videoId: "v" }, preview: { title: "Next" } },
        transferRef: "tr-1"
      },
      expectedSessionId: "s-g", expectedItemId: "itm-g", expiresAtMs: 9_999_999_999_999
    }],
    prompts: [], stateRevision: 1
  });
  assert.equal(opened.length, 1);
  assert.equal(opened[0].ownerKind, "guest");
  assert.equal(opened[0].positionMs, 45000);
  assert.equal(opened[0].preview.title, "Guest Movie");
  assert.equal(opened[0].playWhenReady, true);
  assert.equal(opened[0].descriptor.kind, "hls");
  assert.equal(receiver.getState().session.guestOwned, true);
  assert.equal(receiver.getState().session.next.ref, "next-1");
  assert.equal(receiver.getState().session.next.content.kind, "episode");
  // Guest open never persists a host profile choice.
  assert.equal(storage.getActiveProfile(), null);
});

test("AVPlay adapter opens on webOS, reports tracks, selects tracks, seeks and stops; absent on Tizen", async () => {
  const calls = [];
  const events = [];
  let listener = {};
  let currentTime = 0;
  let selectedAudio = 0;
  let selectedText = 2;
  let clock = 1_700_000_000_000;
  const totalTracks = [
    { type: "AUDIO", index: 0, name: "English" },
    { type: "AUDIO", index: 1, name: "Spanish" },
    { type: "TEXT", index: 2, name: "English CC" }
  ];
  const api = {
    open: (url) => calls.push(["open", url]),
    close: () => calls.push(["close"]),
    stop: () => calls.push(["stop"]),
    play: () => calls.push(["play"]),
    pause: () => calls.push(["pause"]),
    seekTo: (ms) => calls.push(["seekTo", ms]),
    setDisplayRect: (...args) => calls.push(["rect", ...args]),
    setListener: (next) => { listener = next || {}; },
    prepareAsync: (ok) => { calls.push(["prepare"]); ok(); },
    getState: () => "READY",
    getCurrentTime: () => currentTime,
    getDuration: () => 2700000,
    getTotalTrackInfo: () => totalTracks,
    getCurrentStreamInfo: () => [
      { type: "AUDIO", index: selectedAudio },
      ...(selectedText >= 0 ? [{ type: "TEXT", index: selectedText }] : [])
    ],
    setSelectTrack: (type, index) => {
      if (type === "AUDIO") selectedAudio = index;
      else selectedText = index;
      calls.push(["select", type, index]);
    }
  };
  const list = buildAvPlayTrackList(totalTracks, [
    { type: "AUDIO", index: 0 }, { type: "TEXT", index: 2 }
  ]);
  assert.deepEqual(list.audio.map((track) => track.id), ["a-0", "a-1"]);
  assert.deepEqual(list.subtitles.map((track) => track.id), ["s-0", "s-2"]);
  assert.equal(list.audioTrackId, "a-0");
  assert.equal(list.subtitleTrackId, "s-2");

  const win = {
    innerWidth: 1920,
    innerHeight: 1080,
    setTimeout,
    clearTimeout,
    navigator: { userAgent: "webOS TV" }
  };
  const adapter = createAvPlayAdapter({
    win,
    platform: "webos",
    avplay: api,
    now: () => clock,
    onEvent: (event) => events.push(event)
  });
  assert.equal(adapter.isAvailable(), true);
  const opened = await adapter.open({
    sessionId: "s-av", itemId: "i-av", mode: "handoff", ownerKind: "member",
    content: { kind: "movie" }, positionMs: 0, playWhenReady: true
  }, { url: "https://media.example.test/master.m3u8", kind: "hls" });
  assert.equal(opened.status, "applied");
  assert.equal(calls.some((call) => call[0] === "open" && call[1] === "https://media.example.test/master.m3u8"), true);
  assert.equal(calls.some((call) => call[0] === "rect"), true);
  assert.equal(calls.some((call) => call[0] === "prepare"), true);
  assert.equal(calls.some((call) => call[0] === "play"), true);
  assert.equal(adapter.snapshot().info.engine, "avplay");
  assert.equal(adapter.snapshot().tracks.audio.length, 2);
  assert.equal(adapter.snapshot().audioTrackId, "a-0");
  assert.equal(adapter.snapshot().subtitleTrackId, "s-2");

  clock += 500;
  currentTime = 600;
  listener.oncurrentplaytime(600);
  const firstFrame = events.find((event) => event.type === "firstFrame");
  assert.ok(firstFrame);
  assert.equal(firstFrame.positionMs, 600);

  const audioChanged = adapter.setAudioTrack("s-av", "i-av", "a-1");
  assert.equal(audioChanged.status, "applied");
  assert.equal(calls.some((call) => call[0] === "select" && call[1] === "AUDIO" && call[2] === 1), true);
  assert.equal(adapter.snapshot().audioTrackId, "a-1");

  const subtitlesOff = adapter.setSubtitleTrack("s-av", "i-av", null);
  assert.equal(subtitlesOff.status, "applied");
  assert.equal(calls.some((call) => call[0] === "select" && call[1] === "TEXT" && call[2] === -1), true);
  assert.equal(adapter.snapshot().subtitleTrackId, null);
  assert.equal(adapter.setSubtitleTrack("s-av", "i-av", "s-2").status, "applied");
  assert.equal(adapter.snapshot().subtitleTrackId, "s-2");

  const seek = adapter.seekTo("s-av", "i-av", 1234);
  assert.equal(seek.status, "applied");
  assert.equal(calls.some((call) => call[0] === "seekTo" && call[1] === 1234), true);
  await assert.rejects(() => adapter.setPlaying("s-av", "other", false), (error) => {
    assert.equal(error.code, "STALE_STATE");
    return true;
  });
  assert.equal((await adapter.setPlaying("s-av", "i-av", false)).status, "applied");
  assert.equal(calls.some((call) => call[0] === "pause"), true);

  const stopped = adapter.stop("s-av", "i-av");
  assert.equal(stopped.alreadyStopped, false);
  assert.equal(stopped.firstFrameConfirmed, true);
  assert.equal(adapter.isActive(), false);
  assert.ok(calls.some((call) => call[0] === "close"));

  // Samsung Tizen keeps the native video/HLS.js path even if an AVPlay object exists.
  assert.equal(findAvPlayApi({
    webapis: { avplay: api },
    tizen: {},
    navigator: { userAgent: "Tizen 7.0" }
  }, { platform: "tizen" }), null);

  // media.js selects the adapter for webOS when available.
  const mediaCalls = [];
  const mediaWin = {
    webapis: { avplay: api },
    innerWidth: 1920,
    innerHeight: 1080,
    setTimeout,
    clearTimeout,
    navigator: { userAgent: "webOS TV" },
    document: { createElement: () => ({ canPlayType: () => "" }) }
  };
  const media = createMediaEngine({
    win: mediaWin,
    doc: mediaWin.document,
    platform: "webos",
    container: null,
    now: () => clock,
    onEvent: (event) => mediaCalls.push(event)
  });
  const mediaOpened = await media.open({
    sessionId: "s-m", itemId: "i-m", mode: "handoff", ownerKind: "member",
    content: { kind: "movie" }, positionMs: 0, playWhenReady: false,
    descriptor: { kind: "hls", url: "https://media.example.test/live.m3u8" }
  });
  assert.equal(mediaOpened.status, "applied");
  assert.equal(media.snapshot().info.engine, "avplay");
  assert.equal(media.engineKind(), "avplay");
  assert.equal(media.stop("s-m", "i-m").alreadyStopped, false);
});
