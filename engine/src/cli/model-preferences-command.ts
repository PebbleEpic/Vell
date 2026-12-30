/** Explicit local preference commands. Deliberately do not construct provider
 * config or load a credential for read/clear operations. The caller supplies
 * an already validated native provider selection only for explicit mutation. */
import type {Config} from "../core/config.js";
import {ModelPreferences,modelIdentity,type ModelIdentity} from "../core/model-preferences.js";
const usage="Use vell models favorites|recent|default [clear|set], or vell models favorites toggle with an explicit --model and provider.";
function display(ref:ModelIdentity):string{
  return ref.provider+" / "+ref.model+" · endpoint "+ref.endpointIdentity.slice(0,8);
}
function selected(config:Pick<Config,"name"|"endpoint"|"model">|undefined):ModelIdentity{
  if(!config?.model)throw Error("Supply an explicit native model and provider configuration for this preference command");
  // Never copy config into storage; no key, key name, metadata or URL value.
  return modelIdentity(config.name,config.endpoint,config.model);
}
export async function runModelPreferencesCommand(
  prefs:ModelPreferences,values:readonly string[],config?:Pick<Config,"name"|"endpoint"|"model">
):Promise<string>{
  const [action,verb,...rest]=values;
  if(rest.length)throw Error(usage);
  if(action==="favorites"&&verb===undefined){
    const favorites=(await prefs.refresh()).favorites;
    return favorites.length?"Favorite models (preferences, not verified availability):\n"+favorites.map(display).join("\n"):(prefs.persistent?"No favorite models.":"No favorite models in this temporary process; disk preferences were not read.");
  }
  if(action==="favorites"&&verb==="toggle"){
    const model=selected(config),added=await prefs.toggleFavorite(model);
    return (added?"Added favorite: ":"Removed favorite: ")+display(model)+". Availability not verified."+(prefs.persistent?"":" Temporary only; disk preferences unchanged.");
  }
  if(action==="recent"&&verb===undefined){
    const recent=(await prefs.refresh()).recent;
    return recent.length?"Recently selected models (availability not verified):\n"+recent.map(display).join("\n"):(prefs.persistent?"No recently selected models.":"No recently selected models in this temporary process; disk preferences were not read.");
  }
  if(action==="default"){
    if(verb===undefined){
      const model=(await prefs.refresh()).projectDefault;
      return model?"Project model default: "+display(model)+". Availability not verified; explicit selection takes precedence.":(prefs.persistent?"No project model default.":"No project model default in this temporary process; disk preferences were not read.");
    }
    if(verb==="clear"){await prefs.setDefault(null);return prefs.persistent?"Project model default cleared.":"Temporary project model default cleared; disk preferences unchanged.";}
    if(verb==="set"){
      const model=selected(config);await prefs.setDefault(model);
      return (prefs.persistent?"Project model default saved: ":"Temporary project model default set: ")+display(model)+(prefs.persistent?". Used only when no explicit model is selected and provider endpoint matches.":". Not saved; disk preferences unchanged.");
    }
  }
  throw Error(usage);
}
