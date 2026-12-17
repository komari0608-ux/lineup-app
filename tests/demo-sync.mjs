// Volatile demo user, only on a demo-* Auth emulator on IPv4 loopback.
// This file and preview.mjs are excluded from Firebase Hosting.
import {randomUUID} from 'node:crypto';
import {preview} from './preview.mjs';
const demo={email:'preview-'+randomUUID()+'@example.invalid',password:randomUUID()};
const result=await fetch('http://127.0.0.1:9199/identitytoolkit.googleapis.com/v1/accounts:signUp?key=test-key',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...demo,returnSecureToken:true}),redirect:'error'
});
if(!result.ok)throw Error('Local Auth emulator is required');
for(const port of [4184,4185]){
  const {url}=await preview(port,demo);
  console.log('Emulator preview '+url);
}
