import {SUPABASE_URL,SUPABASE_ANON_KEY} from '../../config.js';
import {AuthManager} from '../auth/authManager.js';
import {SessionStore} from '../storage/sessionStore.js';
import {ProfileManager} from './profileManager.js';
import {createLiveGuidePreferences} from './liveGuidePreferencesClient.js';

export const LiveGuidePreferences=createLiveGuidePreferences({
  context:()=>({authenticated:AuthManager.isAuthenticated,user:AuthManager.getUserId(),session:AuthManager.sessionGeneration,
    profile:Number(ProfileManager.getActiveProfileId())||1,token:SessionStore.accessToken}),
  fetchImpl:(...args)=>fetch(...args),
  storage:{getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)},
  url:SUPABASE_URL+'/functions/v1/livetv-cloud/v1/setup',anonKey:SUPABASE_ANON_KEY
});
