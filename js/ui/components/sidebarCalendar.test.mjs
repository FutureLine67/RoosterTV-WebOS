import assert from "node:assert/strict";
import test from "node:test";
import {
  ROOT_SIDEBAR_ITEMS,
  sidebarItems
} from "./sidebarNavigationHelpers-01-root-sidebar-items.js";

test("calendar follows Library before Android's TV sections", () => {
  assert.deepEqual(
    ROOT_SIDEBAR_ITEMS.map((item) => item.action),
    ["gotoHome", "gotoSearch", "gotoLibrary", "gotoCalendar", "gotoLive", "gotoLocal", "gotoSports", "gotoSettings"]
  );
});

test("hiding the calendar removes only its sidebar entry", () => {
  assert.deepEqual(
    sidebarItems({ hideCalendar: true }).map((item) => item.action),
    ["gotoHome", "gotoSearch", "gotoLibrary", "gotoLive", "gotoLocal", "gotoSports", "gotoSettings"]
  );
});

test("discover keeps its sidebar slot when enabled", () => {
  assert.deepEqual(
    sidebarItems({ discoverLocation: "in_sidebar" }).map((item) => item.action),
    ["gotoHome", "gotoSearch", "gotoDiscover", "gotoLibrary", "gotoCalendar", "gotoLive", "gotoLocal", "gotoSports", "gotoSettings"]
  );
});
