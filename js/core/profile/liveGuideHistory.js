import {createLiveGuideHistory} from './liveGuideHistoryModel.js';
import {LiveGuidePreferences} from './liveGuidePreferences.js';
import {AuthManager} from '../auth/authManager.js';
import {ProfileManager} from './profileManager.js';

export function liveGuideHistoryOwner(){return {authenticated:AuthManager.isAuthenticated,user:AuthManager.getUserId(),session:AuthManager.sessionGeneration,profile:Number(ProfileManager.getActiveProfileId())||1};}
export const recordLiveGuideHistory=createLiveGuideHistory({context:liveGuideHistoryOwner,change:action=>LiveGuidePreferences.change(action)});
