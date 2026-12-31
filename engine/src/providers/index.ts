import type {Config} from "../core/config.js";
import type {Provider} from "../core/types.js";
import {loadModelCatalog} from "../core/model-catalog.js";
import { OpenAIProvider } from "./openai.js";
import { AnthropicProvider } from "./anthropic.js";
import {ProviderError,jsonBody,response,lastCompletedTransport,type TransportReport,type FailureDetails,type TransportObserver} from "./http.js";
export {ProviderError,lastCompletedTransport,type TransportReport,type FailureDetails,type ProviderErrorKind,type TransportObserver,type TransportEvent} from "./http.js";
export const makeProvider=(c:Config,observer?:TransportObserver):Provider=>c.protocol==="anthropic"?new AnthropicProvider(c,observer):new OpenAIProvider(c,observer);
export type ConnectionTest={
  ok:boolean;detail:string;modelCount?:number;modelFound?:boolean;
  authentication:"verified"|"unverified";status?:number;failure?:FailureDetails;transport?:TransportReport;
};
/** Explicit GET-only connection check. A catalogue is not an inference test,
 * and many catalogues are public, so successful listing cannot prove auth. */
export async function testConnection(config:Config,signal?:AbortSignal,observer?:TransportObserver):Promise<ConnectionTest>{
  let authentication:ConnectionTest["authentication"]="unverified";
  try{
    if(config.name==="openrouter"&&config.endpoint.href==="https://openrouter.ai/api/v1"){
      const result=await jsonBody(await response(config,"/key","GET",undefined,signal,observer));
      if(!result||typeof result!=="object"||Array.isArray(result)||!("data" in result)||!result.data||typeof result.data!=="object"||Array.isArray(result.data))
        throw new ProviderError("Unexpected credential check response");
      authentication="verified";
    }
    const provider=makeProvider(config,observer);
    const {models}=await loadModelCatalog(config,provider,{refresh:true,...(signal?{signal}:{})});
    // These exact official catalogues require authentication. Never infer
    // credential acceptance from a public list or a custom endpoint.
    if(config.key&&(
      config.name==="openai"&&config.endpoint.href==="https://api.openai.com/v1"||
      config.name==="anthropic"&&config.endpoint.href==="https://api.anthropic.com/v1"||
      config.name==="novita"&&config.endpoint.href==="https://api.novita.ai/openai/v1"||
      config.name==="perplexity"&&config.endpoint.href==="https://api.perplexity.ai/orchestrator/v1"||
      config.name==="siliconflow"&&config.endpoint.href==="https://api.siliconflow.com/v1"))authentication="verified";
    const transport=lastCompletedTransport(provider);
    const modelFound=config.model?models.some(m=>m.id===config.model):undefined;
    return {ok:true,authentication,modelCount:models.length,...(transport?{transport}:{}),...(modelFound===undefined?{}:{modelFound}),
      detail:"Catalogue reachable · "+models.length+" model(s) listed. "+
      (authentication==="verified"?"Credential accepted by an authenticated API. ":"Authentication not verified by catalogue. ")+
      (modelFound===undefined?"":modelFound?"Selected model listed. ":"Selected model not listed in returned catalogue. ")+
      "Inference access and quota not tested."+ (transport&&transport.attempts>1?" Catalogue recovered after one bounded GET retry.":"")};
  }catch(error){
    return {ok:false,authentication,detail:error instanceof ProviderError?error.message:"Catalogue connection test failed or was cancelled.",
      ...(error instanceof ProviderError?{failure:error.failure,...(error.status===undefined?{}:{status:error.status})}:{})};
  }
}
