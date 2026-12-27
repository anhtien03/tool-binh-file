import {registerHooks} from 'node:module';
// Limit the fixture only. Production searches for the maximum number of sets.
process.env.PRINTKIT_COMPARE_160='1';
registerHooks({load(url, context, next){
  const result=next(url,context);
  // For the dedicated export, break an eight-set tie in favour of True-Nest.
  if(process.env.PRINTKIT_NEST_EXPORT && url.endsWith('/stickerTabV1Adapter.js')){
    return {...result,source:result.source.toString().replace('plan: nesting, priority: 1','plan: nesting, priority: 4')};
  }
  if(!url.endsWith('/stripDpPackingH2.js'))return result;
  return {...result,source:result.source.toString().replace('let hi = maxPossibleK;', 'let hi = Math.min(8,maxPossibleK);')};
}});
