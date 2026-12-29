import {createServer} from 'node:http';
import {createReadStream,statSync} from 'node:fs';
const types = {html:'text/html',js:'text/javascript',css:'text/css',json:'application/json',woff2:'font/woff2',webp:'image/webp',glb:'model/gltf-binary'};
export const server = createServer((req,res) => {
  if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
  let path = req.url.split('?')[0];
  if (path === '/') return res.writeHead(302,{Location:'/workshop/?task=robot#home'}).end();
  if (path === '/workshop/') path += 'index.html';
  const type = types[path.split('.').pop()];
  if (!type || !/^\/(workshop|tasks)\/[\w./-]+$/.test(path) || path.includes('..')) return res.writeHead(404).end();
  const file = new URL('.'+path,import.meta.url);
  const stat = statSync(file,{throwIfNoEntry:false});
  if (!stat?.isFile()) return res.writeHead(404).end();
  res.writeHead(200,{'Content-Type':type,'Content-Length':stat.size,'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'"});
  if (req.method==='HEAD') return res.end();
  createReadStream(file).on('error',()=>res.destroy()).pipe(res);
});
server.listen(Number(process.env.PORT ?? 4173),'127.0.0.1',()=>console.log(`http://127.0.0.1:${server.address().port}/`));
