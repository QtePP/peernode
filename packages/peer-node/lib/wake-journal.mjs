import {DatabaseSync} from 'node:sqlite'
import {constants,lstatSync,realpathSync,openSync,closeSync} from 'node:fs'
import {dirname,isAbsolute} from 'node:path'
import {binding,ensure,digest,reference,uuid} from './wake-wire.mjs'

function storage(file){
  if(file===':memory:')return
  ensure(isAbsolute(file),'ABSOLUTE_JOURNAL_REQUIRED')
  const root=dirname(file),dir=lstatSync(root)
  ensure(dir.isDirectory()&&realpathSync(root)===root&&dir.uid===process.getuid()&&!(dir.mode&0o077),'UNSAFE_ROOT')
  const fd=openSync(file,constants.O_CREAT|constants.O_NOFOLLOW|constants.O_RDWR,0o600)
  closeSync(fd)
  const info=lstatSync(file)
  ensure(info.isFile()&&info.nlink===1&&info.uid===process.getuid()&&!(info.mode&0o077)&&realpathSync(file)===file,'UNSAFE_JOURNAL')
}
const protectedFields=new Set(['requestId','requestSeq','requestAt','resultId','resultSeq','resultAt',
  'acceptedAt','started','ended','bodyHash','answerHash','proof','holdStage','reportedAt','ackAt'])
const validTransition={
  reserved:['sending'],sending:['waiting'],waiting:['inspecting'],
  received:['running'],running:['produced'],produced:['replying'],replying:['replied'],
  inspecting:['reviewed'],reviewed:['done'],
}
// This file is private to a single registered address. No prompt, decrypted
// answer, nonce or capability is journalled. Ambiguous effects stay held.
export function openWakeJournal(file,identity) {
  const me=binding(identity)
  storage(file)
  const db=new DatabaseSync(file,{allowExtension:false})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500; PRAGMA synchronous=FULL')
    const appId=db.prepare('PRAGMA application_id').get().application_id
    ensure(appId===0x504e5731||(appId===0&&!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()),'WRONG_JOURNAL')
    db.exec(`BEGIN IMMEDIATE;
      PRAGMA application_id=1347311409;
      CREATE TABLE IF NOT EXISTS identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1),fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work(
        slot TEXT PRIMARY KEY,kind TEXT NOT NULL,ref TEXT NOT NULL,peer TEXT NOT NULL,peerBinding TEXT NOT NULL,
        type TEXT NOT NULL,untilMs INTEGER NOT NULL,phase TEXT NOT NULL,created INTEGER NOT NULL,changed INTEGER NOT NULL,
        requestId TEXT UNIQUE,requestSeq INTEGER,requestAt INTEGER,resultId TEXT UNIQUE,resultSeq INTEGER,resultAt INTEGER,
        acceptedAt INTEGER,started INTEGER,ended INTEGER,bodyHash TEXT,answerHash TEXT,proof TEXT,
        holdStage TEXT,reportedAt INTEGER,ackAt INTEGER);
      CREATE INDEX IF NOT EXISTS wake_ref ON work(ref);
      CREATE TABLE IF NOT EXISTS steps(slot TEXT,phase TEXT,at INTEGER,PRIMARY KEY(slot,phase));`)
    db.prepare('INSERT OR IGNORE INTO identity VALUES(1,?)').run(me.fingerprint)
    ensure(db.prepare('SELECT fingerprint FROM identity').get().fingerprint===me.fingerprint,'IDENTITY_CHANGED')
    db.exec('COMMIT')
  }catch(e){db.close();throw e}
  const find=db.prepare('SELECT * FROM work WHERE slot=?')
  const event=db.prepare('INSERT INTO steps VALUES(?,?,?)')
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const x=fn();db.exec('COMMIT');return x}
    catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
  }
  const slot=(kind,peer,ref)=>digest(JSON.stringify([kind,kind==='out'?me.address:peer,ref]))
  function reserve({kind,ref,peer,type,untilMs,bodyHash,request,now}){
    ensure(['in','out'].includes(kind)&&reference(ref)&&untilMs>now,'BAD_RESERVATION')
    const target=binding(peer)
    const key=slot(kind,target.address,ref),phase=kind==='out'?'reserved':'received'
    return transaction(()=>{
      const prior=find.get(key)
      if(prior){
        ensure(prior.peerBinding===target.fingerprint&&prior.type===type&&prior.bodyHash===bodyHash&&
          (kind==='out'||prior.requestId===request.id),'TASK_CONFLICT')
        return {job:prior,duplicate:true}
      }
      db.prepare(`INSERT INTO work(slot,kind,ref,peer,peerBinding,type,untilMs,phase,created,changed,
        requestId,requestSeq,requestAt,bodyHash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        key,kind,ref,target.address,target.fingerprint,type,untilMs,phase,now,now,
        request?.id??null,request?.seq??null,request?.at??null,bodyHash)
      event.run(key,phase,now)
      return {job:find.get(key),duplicate:false}
    })
  }
  function update(job,next,now,patch={}){
    const fields=Object.keys(patch)
    ensure(fields.every(k=>protectedFields.has(k))&&
      (validTransition[job.phase]?.includes(next)||next==='held'&&validTransition[job.phase]),'INVALID_TRANSITION')
    return transaction(()=>{
      const assignments=fields.map(k=>k+'=?')
      const changed=db.prepare('UPDATE work SET phase=?,changed=?'+(assignments.length?','+assignments.join(','):'')+
        ' WHERE slot=? AND phase=?').run(next,now,...fields.map(k=>patch[k]),job.slot,job.phase)
      ensure(changed.changes===1,'ALREADY_CLAIMED')
      event.run(job.slot,next,now)
      return find.get(job.slot)
    })
  }
  return Object.freeze({
    me,reserve,update,bySlot:key=>find.get(key),
    outgoing:ref=>find.get(slot('out',null,ref)),
    original:id=>uuid(id)?db.prepare("SELECT * FROM work WHERE kind='out' AND requestId=?").get(id):undefined,
    claimed:id=>uuid(id)?db.prepare("SELECT * FROM work WHERE (kind='in' AND requestId=?) OR (kind='out' AND resultId=?)").get(id,id):undefined,
    inspect(ref){
      ensure(reference(ref),'BAD_REFERENCE')
      return db.prepare('SELECT * FROM work WHERE ref=? ORDER BY created').all(ref).map(job=>({...job,
        proof:job.proof?JSON.parse(job.proof):null,steps:db.prepare('SELECT phase,at FROM steps WHERE slot=? ORDER BY rowid').all(job.slot)}))
    },
    close(){db.close()}
  })
}
