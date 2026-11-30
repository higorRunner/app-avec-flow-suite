import { textMessageError, validContextMapping } from '../public/message-contract.js';
import { assert } from './security.mjs';

export function messageContent(context,{channel,template},{body,mapping},columns) {
  if(channel.type==='whatsapp'){
    const error=textMessageError(context,body,columns);
    assert(!error,error);
    return {templateId:null,body:body.trim(),mapping:{}};
  }
  assert(validContextMapping(context,template.variables,mapping,columns),
    context==='csat'?'Preencha os campos e inclua o link da avaliação em um campo do modelo CSAT.':
      'Escolha uma informação disponível para cada campo do modelo.');
  return {templateId:template.id,body:null,mapping:mapping||{}};
}
