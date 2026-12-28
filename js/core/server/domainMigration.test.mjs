import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBackendUrl, createServerConfiguration } from './serverConfiguration.js';

test('owned saved backend origins migrate and unrelated hosts remain intact', () => {
 assert.equal(normalizeBackendUrl('https://roostertv-api.nolanslab.cc'), 'https://api.roostertv.app');
 assert.equal(normalizeBackendUrl('https://api.roostertv.nolanslab.cc/'), 'https://api.roostertv.app');
 assert.equal(normalizeBackendUrl('https://custom.example'), 'https://custom.example');
 assert.equal(normalizeBackendUrl('https://roostertv-api.nolanslab.cc.evil.example'), 'https://roostertv-api.nolanslab.cc.evil.example');
 assert.equal(normalizeBackendUrl('https://user:secret@roostertv-api.nolanslab.cc'), '');
});

test('owned stored verification base retains the linking code after migration', () => {
 const config=createServerConfiguration({backendUrl:'https://roostertv-api.nolanslab.cc', publishableKey:'public', tvLoginWebBaseUrl:'https://roostertv.nolanslab.cc/tv', deviceLoginWebBaseUrl:'https://roostertv.nolanslab.cc/tv'});
 const link=new URL(config.deviceLoginWebBaseUrl);
 link.searchParams.set('code','ABCD1234');link.searchParams.set('session','fixture-session');
 assert.equal(link.origin,'https://roostertv.app');assert.equal(link.pathname,'/link');
 assert.equal(link.searchParams.get('code'),'ABCD1234');assert.equal(link.searchParams.get('session'),'fixture-session');
});
