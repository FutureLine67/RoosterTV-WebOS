import {CalendarPreferences} from "../../../core/calendar/calendarPreferences.js";
import {liveChannelIdentity} from "../../../core/calendar/liveChannelIdentity.js";

export const LiveGuideCalendar = {
  paintGuideCalendar(selected) {
    if (this.state?.selectedProgramme !== selected) return;
    const button = this.container?.querySelector('[data-live-action="save-programme"]');
    if (button) {
      button.setAttribute("aria-disabled", String(Boolean(selected.calendarBusy)));
      button.textContent = selected.calendarBusy ? "Loading Calendar…" : selected.calendarSaved === undefined ? "Retry Calendar" : selected.calendarSaved ? "Remove from Calendar" : "Add to Calendar";
    }
    const status = this.container?.querySelector('#live-tv-manager [role="status"]');
    if (status) status.textContent = selected.status || "";
  },
  async updateGuideCalendar(change = false) {
    const state = this.state, selected = state?.selectedProgramme, generation = this.loadToken;
    if (!selected || selected.calendarBusy || !this.channelOwnerCurrent(state, generation)) return;
    const current = () => this.channelOwnerCurrent(state, generation) && state.selectedProgramme === selected;
    const ch = liveChannelIdentity(selected.channel.sourceId || state.sourceId, selected.channel);
    const start = selected.programme.start.getTime();
    const target = {id:"air|" + ch + "|" + start,type:"airing",ch,chName:selected.channel.name,
      name:selected.programme.title,start,stop:selected.programme.stop.getTime()};
    const updating = change && selected.calendarSaved !== undefined;
    selected.calendarBusy = true;
    this.paintGuideCalendar(selected);
    try {
      const prefs = updating ? await CalendarPreferences.change({type:selected.calendarSaved ? "removeAiring" : "saveAiring",target}) : await CalendarPreferences.load();
      if (!current()) return;
      selected.calendarSaved = prefs.follows.some(row => row.id === target.id && row.type === "airing");
      if (change) selected.status = updating ? (selected.calendarSaved ? "Added to Calendar" : "Removed from Calendar") : "";
    } catch (error) {
      if (current()) selected.status = error.message;
    } finally {
      if (current()) { selected.calendarBusy = false; this.paintGuideCalendar(selected); }
    }
  }
};
