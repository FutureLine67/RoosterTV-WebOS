# Sports broadcaster matching

`channelMatching.js` matches listed broadcasters against channel names using the
aliases and exclusions from the owned Android TV `SportsMatcher.kt`. It preserves
`+` as `plus`, supports alternative labels such as FS1 / FOX Sports 1, and requires
every distinctive word for an unlisted regional network. Provider names and group
labels cannot qualify a channel for a listed broadcaster. Replay services and
separator banners are rejected. At most four suggestions are rendered.

Refresh the generated rules from the WebOS directory:

```powershell
python scripts/sync-android-sports-networks.py
node --test js/ui/screens/sports/channelMatching.test.mjs js/ui/screens/sports/eventSchedule.test.mjs
```

After building, `node scripts/test-sports-all-events.cjs` tests actual game-detail
buttons for ESPN+, FOX, and FS1 along with schedule navigation, paging, profile
league preferences, caching, and cancellation. It uses fixture API responses and
Microsoft Edge through Playwright. Set `NODE_PATH` to an installed Playwright
module directory if it is not installed locally. To test packaged store assets,
extract the candidate WGT into an empty directory and set `STORE_EVENTS_ROOT` to
that directory. The store run also checks that setup descriptions do not advertise
add-ons or plug-ins.

This is the broadcaster-name portion of Android matching. Android's guide-time
matching, custom bindings, preferences, ranking, and full event-name matcher are
still separate parity work. A suggested broadcaster is not proof that a provider
carries the event in a particular market.
