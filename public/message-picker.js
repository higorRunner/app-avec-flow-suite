import { h, messageBubble, select, textarea } from './ui.js';
import { interpolateMessage, maxTextMessageLength, messageFields, textMessageError, validContextMapping, validParameters } from './message-contract.js';

const configurations = new WeakMap();

function findSelection(config) {
  return config.models(config.channel.value).find(model => model.id === config.value?.templateId);
}

/**
 * @typedef {{id:string,name:string,body:string,variables:string[]}} MessageTemplate
 * @typedef {{templateId?:string|null,mapping?:Record<string,string>,params?:string[],body?:string}} MessageSelection
 * @typedef {{label:string,channel:HTMLSelectElement,models:(channel:string)=>MessageTemplate[],
 * reportColumns?:string[],value?:MessageSelection|null,isTextChannel?:(channel:string)=>boolean,
 * literal?:boolean,optional?:boolean,replacedOnChannelChange?:boolean,context:()=>import('./message-contract.js').MessageContext}} MessageConfig
 * @param {HTMLElement} host
 * @param {MessageConfig} config
 */
export function mountMessageConfig(host, config) {
  configurations.set(host,config);
  if (!config.replacedOnChannelChange) config.channel.addEventListener('change',() => {
    config.value = null;
    paint(host,config);
  });
  host.addEventListener('click',async event => {
    const trigger = event.target.closest('button');
    if (!trigger || trigger.disabled) return;
    if(trigger.hasAttribute('data-insert-message-field')){
      const field=host.querySelector('select');
      const editor=host.querySelector('textarea');
      if(!field.value){field.focus();return}
      const token='{{'+field.value+'}}';
      if(editor.value.length-(editor.selectionEnd-editor.selectionStart)+token.length>maxTextMessageLength){
        host.querySelector('.message-config-status').textContent='A mensagem pode ter até 4.096 caracteres.';
        return;
      }
      editor.setRangeText(token,editor.selectionStart,editor.selectionEnd,'end');
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      editor.focus();
      return;
    }
    trigger.disabled = true;
    trigger.setAttribute('aria-busy','true');
    trigger.removeAttribute('aria-label');
    trigger.textContent = 'Abrindo…';
    try {
      const {openPicker} = await import('./message-dialog.js');
      if (host.isConnected && host.contains(trigger)) {
        openPicker(host,config,{saved:findSelection(config),fields:fieldsFor(config),validate,paint});
      }
    } catch {
      host.querySelector('.message-config-status').textContent = 'Falha ao abrir o catálogo. Tente novamente.';
    } finally {
      trigger.removeAttribute('aria-busy');
      trigger.disabled = false;
      trigger.textContent = findSelection(config) ? 'Editar modelo' : 'Escolher modelo';
      trigger.setAttribute('aria-label',triggerLabel(config));
    }
  });
  host.addEventListener('input',event=>{
    if(event.target!==host.querySelector('textarea'))return;
    config.value={body:event.target.value};
    host.querySelector('.message-config-status').textContent='';
    previewText(host,config);
  });
  paint(host,config);
}

function fieldsFor(config) {
  const fields = messageFields(config.context());
  for (const column of config.reportColumns||[]) {
    const label = column.replaceAll('_',' ');
    fields.push({key:'column:'+column,label:'Relatório · '+label,example:'['+label+']'});
  }
  return fields;
}

function triggerLabel(config) {
  return (findSelection(config) ? 'Editar ' : 'Escolher ')+config.label.toLocaleLowerCase('pt-BR');
}

function paint(host,config) {
  if(config.isTextChannel?.(config.channel.value)){
    host.innerHTML=`<div class="stack">
      ${textarea('Texto da mensagem',host.id+'-text',config.value?.body,'maxlength="'+maxTextMessageLength+'"')}
      ${select('Campo para personalizar',host.id+'-field',[['','Selecione um campo'],...fieldsFor(config).map(field=>[field.key,field.label])])}
      <div class="actions"><button type="button" class="btn small" data-insert-message-field>Inserir campo</button></div>
      ${config.context()==='csat'?'<p class="hint">Insira o link individual da pesquisa para receber a avaliação.</p>':''}
      <p class="hint message-config-status" role="status"></p>
      <div class="message-picker-preview" aria-label="Prévia da mensagem" hidden></div>
    </div>`;
    previewText(host,config);
    return;
  }
  const model = findSelection(config);
  const available = config.models(config.channel.value).length;
  const problem = model && validate(config,model,config.value);
  const hint = !config.channel.value ? 'Selecione um canal para ver os modelos.' :
    config.value?.templateId && !model ? 'O modelo salvo ficou indisponível. Escolha outro.' :
    !available ? 'Este canal não tem modelos textuais aprovados.' :
    problem || (model ? `${model.variables.length} campo(s) · WhatsApp Oficial` : 'Escolha um modelo textual aprovado.');
  host.innerHTML = `<div class="message-config">
    <div><strong>${h(config.label)}</strong>${model ? `<p>${h(model.name)}</p>` : ''}
      <p class="hint">${h(hint)}</p><p class="hint message-config-status" role="status"></p></div>
    <button type="button" class="btn ${model && !problem ? '' : 'primary'}" aria-label="${h(triggerLabel(config))}" ${available ? '' : 'disabled'}>
      ${model ? 'Editar modelo' : 'Escolher modelo'}</button></div>`;
}

function previewText(host,config){
  const preview=host.querySelector('.message-picker-preview');
  const body=config.value?.body||'';
  const examples=new Map(fieldsFor(config).map(field=>[field.key,field.example]));
  preview.hidden=!body.trim();
  preview.innerHTML=preview.hidden?'':messageBubble(interpolateMessage(body,key=>examples.get(key)));
}

export function refreshMessageConfig(host) {
  const config = configurations.get(host);
  if (config) paint(host,config);
}

function validate(config,model,value) {
  if (!model) return 'Escolha um modelo aprovado.';
  if (config.literal && !validParameters(model.variables,value.params)) return 'Preencha todos os valores do modelo.';
  const context = config.context();
  if (!config.literal && !validContextMapping(context,model.variables,value.mapping,new Set(config.reportColumns))) {
    return context === 'csat' ? 'Preencha os campos e inclua o link individual da pesquisa.' : 'Escolha uma informação disponível para cada campo.';
  }
  return '';
}

export function readMessageConfig(host, required = true) {
  const config = configurations.get(host);
  if (!config && required) throw Error('Carregue a configuração da mensagem para continuar.');
  if (!config) return {templateId:null,mapping:{},params:[]};
  if(config.isTextChannel?.(config.channel.value)){
    const body=config.value?.body||'';
    const error=required&&textMessageError(config.context(),body,config.reportColumns);
    if(error){
      host.querySelector('textarea').focus();
      throw Error(error);
    }
    return {body,templateId:null,mapping:{},params:[]};
  }
  const model = findSelection(config);
  const error = required && validate(config,model,config.value);
  if (error) {
    const trigger=host.querySelector('button');
    (trigger.disabled ? config.channel : trigger).focus();
    throw Error(config.label + ' — ' + error);
  }
  return model ? config.value : {templateId:null,mapping:{},params:[]};
}

