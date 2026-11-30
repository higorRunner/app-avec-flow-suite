import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { application } from '../server/application.mjs';
import { feedback } from '../server/feedback.mjs';
import { secretBox } from '../server/security.mjs';
import { fixture } from './support.mjs';

test('QR-only units can send simulated routines, scheduled CSAT, professional alerts and reports',async()=>{
  const f=await fixture();
  try{
    const migration=await readFile(new URL('../sql/ATUALIZAR_MENSAGENS_QR_CODE.sql',import.meta.url),'utf8');
    await f.pg.exec('ALTER TABLE public.fs_rules DROP CONSTRAINT fs_rules_message_content, DROP COLUMN message_body, ALTER COLUMN template_id SET NOT NULL');
    await f.pg.exec(migration);
    await f.pg.exec(migration);
    const secrets=secretBox('qr-test-credentials');
    const survey=feedback({db:f.db,publicOrigin:'https://survey.example.test',secret:'qr-test-survey'});
    const catalog=async()=>({tenantId:'10',channels:[{external_id:'2',name:'QR',type:'whatsapp',active:true}],templates:[]});
    const sent=[];
    const app=application({db:f.db,secrets,catalog,survey,send:async(_sender,payload)=>{
      sent.push(payload);return {status:'sent',externalId:'qr-'+sent.length};
    }});
    const master={id:randomUUID(),master:true};
    await f.db.insert('fs_users',{id:master.id,email:'qr@example.test',name:'Master QR',password_hash:'test'});
    const [unit]=await f.db.insert('fs_units',{name:'Unidade QR',slug:'qr-unit',catalog_tenant:'10'});
    const path='/units/'+unit.id;
    const imported=await catalog();
    await f.db.rpc('fs_catalog_commit',{p_unit:unit.id,p_channels:imported.channels,p_templates:[],p_tenant:'10'});
    const [channel]=await f.db.select('fs_channels',{unit_id:'eq.'+unit.id});
    const baseUrl='https://api.example.test';
    await f.db.insert('fs_credentials',{unit_id:unit.id,kind:'catalog',encrypted:secrets.encrypt({baseUrl})});
    const claims=Buffer.from(JSON.stringify({tenantId:10,sessionId:2,channelType:'whatsapp',exp:Date.now()/1000+3600})).toString('base64url');
    await app.route(master,'POST',path+'/sender',{channel_id:channel.id,enabled:true,
      url:baseUrl+'/v1/api/external/00000000-0000-0000-0000-000000000001',token:'fake.'+claims+'.signature'});
    const [contact]=await f.db.insert('fs_contacts',{unit_id:unit.id,name:'Ana',phone:'+5511999990101',consent:true});
    const [service]=await f.db.insert('fs_services',{unit_id:unit.id,name:'Corte'});
    const yesterday=new Date(Date.now()-86400000).toISOString();
    await f.db.insert('fs_appointments',{unit_id:unit.id,contact_id:contact.id,service_id:service.id,
      scheduled_at:yesterday,completed_at:yesterday,status:'finalized'});
    const defaults={channel_id:channel.id,send_time:'00:00',delay_days:1,cooldown_days:0,appointment_statuses:['finalized']};
    const [rule]=await app.route(master,'POST',path+'/rules',{...defaults,name:'Pós-atendimento',type:'post_service',body:'Olá, {{customer.name}}!'});
    assert.equal(rule.template_id,null);
    assert.equal(rule.message_body,'Olá, {{customer.name}}!');
    const simulation=await app.route(master,'POST',path+'/simulate',{rule_id:rule.id});
    assert.deepEqual(simulation.items.map(item=>item.id),[contact.id]);
    await assert.rejects(app.route(master,'POST',path+'/rules',{...defaults,name:'CSAT',type:'csat',body:'Olá, {{customer.name}}!'}),/link individual/);
    const [csat]=await app.route(master,'POST',path+'/rules',{...defaults,name:'CSAT',type:'csat',delay_days:1,enabled:true,
      body:'Ana, avalie em {{feedback.url}}'});
    const armedAt=new Date(Date.now()-3*86400000).toISOString();
    await f.db.update('fs_rules',{id:'eq.'+csat.id},{armed_at:armedAt});
    await app.route(master,'POST',path+'/settings',{alerts:{channel_id:channel.id,stock_enabled:true,arrival_enabled:true,
      stock_body:'Estoque de {{product.name}}: {{product.quantity}}',arrival_body:'{{professional.name}}, {{customer.name}} chegou.'}});
    await f.db.insert('fs_professionals',{unit_id:unit.id,external_id:'7',name:'Rafa',enabled:true,phone:'+5511999990102'});
    await f.db.insert('fs_appointments',{unit_id:unit.id,contact_id:contact.id,service_id:service.id,
      professional_id:'7',scheduled_at:new Date().toISOString(),arrived_at:new Date().toISOString(),source:'avec',status:'waiting'});
    await f.db.insert('fs_avec_records',{unit_id:unit.id,report_code:'0046',external_key:'snapshot',
      observed_at:new Date().toISOString(),payload:{products:[{external_id:'6',name:'Shampoo',quantity:0,minimum:3,low_stock:true}]}});
    const [snapshot]=await f.db.insert('fs_report_previews',{unit_id:unit.id,user_id:master.id,report_code:'0051',
      rows:[{celular:contact.phone,valor:125}]});
    const report={snapshot_id:snapshot.id,rows:[0],phone_column:'celular',channel_id:channel.id,
      body:'Olá {{customer.name}}, valor: {{column:valor}}'};
    const preview=await app.route(master,'POST',path+'/report-preview',report);
    assert.equal(preview.rows[0].message,'Olá Ana, valor: 125');
    assert.equal((await app.route(master,'POST',path+'/report-send',{...report,confirm:true})).queued,1);
    assert.equal((await app.route(master,'POST',path+'/simulate-send',{rule_id:rule.id,contacts:[contact.id],confirm:true})).queued,1);
    for(let attempt=0;attempt<40&&sent.length<5;attempt++){
      await app.tick();
      await new Promise(resolve=>setTimeout(resolve,15));
    }
    const bodies=sent.map(message=>message.body);
    assert.equal(bodies.length,5,JSON.stringify(await f.db.select('fs_jobs',{select:'status,error,payload'})));
    assert(bodies.includes('Olá, Ana!'));
    assert(bodies.includes('Olá Ana, valor: 125'));
    assert(bodies.includes('Estoque de Shampoo: 0'));
    assert(bodies.includes('Rafa, Ana chegou.'));
    assert(bodies.some(body=>body.startsWith('Ana, avalie em https://survey.example.test/avaliar#')));
    assert(sent.every(message=>!message.templateId));
  }finally{
    await new Promise(resolve=>setTimeout(resolve,30));
    await f.pg.close();
  }
});
