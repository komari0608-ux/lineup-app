// Loopback only. Production hostnames, Firebase configuration and real accounts are not served.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

export async function preview(port=0,baseline=false){
  const server=createServer(async (req,res)=>{
    const p=new URL(req.url,'http://127.0.0.1').pathname.slice(1)||'index.html';
    if(!/^(index\.html|viewer\.html|studio\.css|coach\.js|library\.js|studio\.js|cloud-sync\.mjs|manifest\.webmanifest|assets\/(icons\/)?[\w-]+\.png|tests\/score-preview\.html)$/.test(p)){
      res.writeHead(404);res.end();return;
    }
    try{
      const body=baseline&&p==='index.html'?execFileSync('git',['show','3165c80:index.html'],{cwd:fileURLToPath(new URL('../',import.meta.url))}):await readFile(new URL('../'+p,import.meta.url));
      res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json'})[extname(p)],'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      res.end(body);
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok));
  return {server,url:'http://127.0.0.1:'+server.address().port+'/'};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const {url}=await preview(4173);
  console.log('SKY SHARKS 2.0  '+url);
}
