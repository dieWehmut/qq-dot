import { config } from './lib/core.mjs';
import { makeService } from './lib/bridge.mjs';
export const name='dsh-dot-qq-bridge';
export const inject=Object.freeze([]);
export const Config=Object.freeze({'~standard':Object.freeze({version:1,vendor:name,validate(input){try{return {value:config(input)}}catch{return {issues:[{message:'invalid owner-only bridge configuration'}]}}}})});
export function apply(ctx,raw={}){const opts=config(raw);if(!opts.enabled)return;
 ctx.effect(()=>{const service=makeService(opts);service.start();return ()=>service.close();});
}

