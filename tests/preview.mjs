import {syntheticIndex} from './synthetic-index.mjs';
// Loopback only. Production hostnames, Firebase configuration and real accounts are not served.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname,dirname,join} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

export async function preview(port=0,demo=null){
  const server=createServer(async (req,res)=>{
    const p=new URL(req.url,'http://127.0.0.1').pathname.slice(1)||'index.html';
    if(req.headers.host!=='127.0.0.1:'+server.address().port||!['GET','HEAD'].includes(req.method)){
      res.writeHead(403);res.end();return;
    }
    if(demo&&p==='__/firebase/init.json'){
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify({projectId:'demo-lineup-cloud-test',apiKey:'test-key',authDomain:'localhost',appId:'test-app'}));return;
    }
    if(demo&&/^sdk\/firebase-(app|auth|firestore)\.js$/.test(p)){
      try{
        const sdk=dirname(createRequire(import.meta.url).resolve('firebase/package.json'));
        const file=await readFile(join(sdk,p.slice(4)),'utf8');
        res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});
        res.end(file.replaceAll('https://www.gstatic.com/firebasejs/13.5.1/','/sdk/'));
      }catch{res.writeHead(404);res.end();}
      return;
    }
    if(!/^(index\.html|viewer\.html|studio\.css|coach\.js|library\.js|migration\.js|studio\.js|offline\.js|cloud-sync\.mjs|manifest\.webmanifest|assets\/(icons\/)?[\w-]+\.png|tests\/fixtures\.js|tests\/score-preview\.html)$/.test(p)){
      res.writeHead(404);res.end();return;
    }
    try{
      let body=await readFile(new URL('../'+p,import.meta.url));
      if(p==='index.html')body=syntheticIndex(body);
      if(demo&&p==='cloud-sync.mjs'){
        body=body.toString().replace(/const base = .https:\/\/www\.gstatic\.com\/firebasejs\/.*?;/,"const base = '/sdk';")
          .replace("config.projectId !== 'lineup-app-b4f4e'","config.projectId !== 'demo-lineup-cloud-test'")
          .replace('const auth = authSdk.getAuth(app);',`$&
            authSdk.connectAuthEmulator(auth,'http://127.0.0.1:9199',{disableWarnings:true});`)
          .replace('const db = dbSdk.getFirestore(app);',`$&
            dbSdk.connectFirestoreEmulator(db,'127.0.0.1',8180);
            await authSdk.signInWithEmailAndPassword(auth,${JSON.stringify(demo.email)},${JSON.stringify(demo.password)});`);
      }
      if(p==='index.html'||p==='viewer.html'){
        const connect=demo?' http://127.0.0.1:9199 http://127.0.0.1:8180':'';
        res.setHeader('Content-Security-Policy',"connect-src 'self'"+connect+"; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
        if(demo)body=body.toString()
          .replace("['lineup-app-b4f4e.web.app','lineup-app-b4f4e.firebaseapp.com']","['127.0.0.1']")
          .replace('</head>',"<script>localStorage.lineupCloudEnabled='1'</script><style>.title-text:after{content:'同期テスト'!important}</style></head>");
      }
      res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json'})[extname(p)],'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      if(p==='index.html'&&!demo){
        res.end(body.toString().replace('</body>','<script src="/tests/fixtures.js"></script></body>'));
      }else res.end(body);
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok));
  return {server,url:'http://127.0.0.1:'+server.address().port+'/'};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const {url}=await preview(4183);
  console.log('SKY SHARKS 3.0  '+url);
}
