// Optional integration test: run against the Firestore emulator, never production.
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.env.LINEUP_RULES_TEST_PACKAGE || new URL('./package.json', import.meta.url));
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, collection, setDoc, updateDoc, getDoc, getDocs, deleteDoc, serverTimestamp } = require('firebase/firestore');
if(!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST||'')) throw new Error('FIRESTORE_EMULATOR_HOST must point to a local emulator.');
const env = await initializeTestEnvironment({
  projectId:'demo-lineup-cloud-test',
  firestore:{ rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8') }
});
after(() => env.cleanup());
beforeEach(() => env.clearFirestore());
const reference = db => doc(db,'lineupUsers','owner','workspace','current');
const record = revision => ({schema:1,revision,payload:'{"schema":1}',deviceId:'test-device',updatedAt:serverTimestamp()});

test('owner can create, get and advance revision', async () => {
  const ref=reference(env.authenticatedContext('owner').firestore());
  await assertSucceeds(setDoc(ref,record(1)));
  await assertSucceeds(setDoc(ref,record(2)));
  const result=await assertSucceeds(getDoc(ref)); assert.equal(result.data().revision,2);
});
test('unauthenticated users cannot read or write', async () => {
  const ref=reference(env.unauthenticatedContext().firestore());
  await assertFails(getDoc(ref)); await assertFails(setDoc(ref,record(1)));
});
test('another signed-in account cannot read or overwrite an owner workspace', async () => {
  await setDoc(reference(env.authenticatedContext('owner').firestore()),record(1));
  const ref=reference(env.authenticatedContext('other').firestore());
  await assertFails(getDoc(ref)); await assertFails(setDoc(ref,record(2)));
});
test('stale revisions and arbitrary additional fields are rejected', async () => {
  const ref=reference(env.authenticatedContext('owner').firestore());
  await setDoc(ref,record(1));
  await assertFails(setDoc(ref,record(1))); await assertFails(setDoc(ref,record(3)));
  await assertFails(setDoc(ref,{...record(2),public:true}));
});
test('delete and collection listing are not enabled', async () => {
  const db=env.authenticatedContext('owner').firestore();
  await setDoc(reference(db),record(1));
  await assertFails(deleteDoc(reference(db)));
  await assertFails(getDocs(collection(db,'lineupUsers','owner','workspace')));
});
test('wrong schema and oversized payloads are rejected', async () => {
  const ref=reference(env.authenticatedContext('owner').firestore());
  await assertFails(setDoc(ref,{...record(1),schema:2}));
  await assertFails(setDoc(ref,{...record(1),payload:'x'.repeat(850001)}));
});

test('v2 draft and records allow only their owner and validate all mutations',async()=>{
  const owner=env.authenticatedContext('owner').firestore(),other=env.authenticatedContext('guest').firestore(),anon=env.unauthenticatedContext().firestore();
  const folder=db=>collection(db,'lineupUsers','owner','v2Records'),item=db=>doc(folder(db),'game');
  const row={scope:'year',revision:1,stamp:'first',payload:'{}',updatedAt:serverTimestamp()};
  for(const db of [other,anon]){
    await assertFails(getDocs(folder(db)));await assertFails(setDoc(item(db),row));
    await assertFails(getDoc(doc(db,'lineupUsers','owner','workspace','studio')));
  }
  await assertSucceeds(setDoc(doc(owner,'lineupUsers','owner','workspace','studio'),record(1)));
  await assertFails(setDoc(item(owner),{...row,isAdmin:true}));
  await assertSucceeds(setDoc(item(owner),row));
  await assertSucceeds(getDocs(folder(owner)));
  for(const db of [other,anon]){
    await assertFails(getDoc(item(db)));await assertFails(deleteDoc(item(db)));
    await assertFails(setDoc(item(db),{...row,revision:2,stamp:'next'}));
  }
  for(const invalid of [{scope:'other'},{stamp:'first'},{revision:3},{revision:'2'},{owner:'guest'},{payload:'x'.repeat(740001)},{payload:4},{updatedAt:new Date(0)},{scope:'../guest'}]){
    await assertFails(setDoc(item(owner),{...row,revision:2,stamp:'next',...invalid}));
  }
  await assertSucceeds(setDoc(item(owner),{...row,revision:2,stamp:'next'}));
  await assertFails(deleteDoc(item(owner)));
});

test('coach link requires authentication and exact ID, is immutable, and only owner can revoke',async()=>{
  const owner=env.authenticatedContext('owner').firestore(),viewer=env.authenticatedContext('coach').firestore(),anon=env.unauthenticatedContext().firestore();
  const ref=db=>doc(db,'coachLinks','a'.repeat(64));
  const data={owner:'owner',createdAt:serverTimestamp(),cipher:'x'.repeat(80)};
  await assertFails(setDoc(ref(viewer),data));await assertFails(setDoc(ref(anon),data));
  await assertFails(setDoc(ref(owner),{...data,roster:[]}));await assertFails(setDoc(ref(owner),{...data,createdAt:new Date(0)}));
  await assertFails(setDoc(ref(owner),{...data,cipher:'a'.repeat(740001)}));
  await assertSucceeds(setDoc(ref(owner),data));await assertSucceeds(getDoc(ref(viewer)));await assertFails(getDoc(ref(anon)));
  for(const db of [owner,viewer,anon]){
    await assertFails(getDocs(collection(db,'coachLinks')));await assertFails(setDoc(ref(db),data));
  }
  const issued=db=>doc(db,'lineupUsers','owner','issuedLinks','a'.repeat(64));
  await assertSucceeds(setDoc(issued(owner),{label:'sample',createdAt:serverTimestamp()}));
  await assertFails(getDoc(issued(viewer)));await assertFails(deleteDoc(issued(owner)));
  await assertFails(deleteDoc(ref(viewer)));await assertFails(deleteDoc(ref(owner)));
  const stop={cipher:'',revokedAt:serverTimestamp()};
  await assertFails(updateDoc(ref(viewer),stop));await assertFails(updateDoc(ref(owner),{...stop,owner:'coach'}));
  await assertSucceeds(updateDoc(ref(owner),stop));await assertSucceeds(deleteDoc(issued(owner)));
  await assertFails(getDoc(ref(viewer)));await assertFails(setDoc(ref(owner),data));
});
