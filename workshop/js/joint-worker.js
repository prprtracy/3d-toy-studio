import { editor } from './joint-core.js';
let session, scan, sentGuides=false;
self.onmessage = ({data: {parts, options, layout, pair, scanAction}}) => {
  try {
    if (parts) session = editor(parts, options);
    // Stop between pairs without discarding the editor session.
    if (scanAction==='stop') { scan=null; return; }
    if (scanAction==='start') scan=session.scan(layout);
    if (scanAction) {
      const {value,done}=scan.next();
      if(done)scan=null;
      return self.postMessage({step:value??{done}});
    }
    if (pair) return self.postMessage({recommendation:session.recommend(layout,...pair)});
    self.postMessage({...session.build(layout), guides: parts || !sentGuides ? session.guides : undefined});
    sentGuides=true;
  } catch (err) {
    scan=null;
    self.postMessage({error: err.message});
  }
};
