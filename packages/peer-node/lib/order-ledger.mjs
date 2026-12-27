import { randomUUID } from 'node:crypto'
import { atomic, check } from './store.mjs'
import { opaque } from './order-wire.mjs'
import { readHandbook, proposeLesson, inspectLesson, reviewLesson } from './order-knowledge.mjs'
import { releaseResources, reserveResources, renewResources, resourceSnapshot } from './order-resources.mjs'

const id = (value) => typeof value === 'string' && /^[\p{L}\p{N}_.:@-]{1,100}$/u.test(value)
const stale = '租约、版本或工单阶段已变化'
// Outside the public opaque tool-step namespace, permanently scoped to
// one order revision. A tool cannot accidentally settle a runtime call.
export const executionStep = 'runtime:once:v1'
const between=(n,lo=0,hi=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=lo&&n<=hi
function validDecision(d) {
  return d && ['solo','review','parallel','contract','modules','shared'].includes(d.mode) &&
    ['local','independent','dependent','dag'].includes(d.shape) &&
    ['boundary','reuse','protected','guard','fixed','solo','rules','observed'].includes(d.reason) &&
    between(d.generation) && between(d.acceptedExamples,0,8) &&
    (d.mode==='shared'?d.roles===0&&d.tokens===0&&d.reason==='rules':between(d.roles,1,64)) &&
    between(d.tokens) && between(d.elapsedMs) && Array.isArray(d.links) && d.links.length<=d.roles*(d.roles-1) &&
    d.links.every(e=>e && between(e.from,1,d.roles) && between(e.to,1,d.roles) &&
      e.from!==e.to && between(e.items,1,64))
}
function view(row) {
  const { key, orderId, revision, state, updatedAt, waitId } = row
  return { key, orderId, revision, state, updatedAt, waitId, resources: JSON.parse(row.needs) }
}

// The trusted host owns this API. A worker never receives this object or the
// expert's signing material. No transaction crosses an await or provider call.
export function orderLedger(db, { server, expert, clock, leaseMs, allowed }) {
  const scope = [server, expert]
  const one = (sql) => db.prepare(sql)
  const write = (sql, ...values) => one(sql).run(...values)
  const fetch = (key) => one('SELECT * FROM orders WHERE server=? AND expert=? AND key=?').get(...scope, key)
  const find = (customer, orderId) =>
    one('SELECT * FROM orders WHERE server=? AND expert=? AND customer=? AND orderId=?').get(
      ...scope,
      customer,
      orderId
    )
  const mail = (message) =>
    one('SELECT * FROM order_mail WHERE server=? AND expert=? AND message=?').get(...scope, message)
  const log = (key, action, now) =>
    write(
      'INSERT INTO order_events(key,revision,action,at) SELECT key,revision,?,? FROM orders WHERE key=?',
      action,
      now,
      key
    )
  const uncertain = (key) => one("SELECT 1 FROM order_effects WHERE key=? AND state='pending'").get(key)
  const execution = (row) =>
    one('SELECT state FROM order_effects WHERE key=? AND revision=? AND step=?')
      .get(row.key, row.revision, executionStep)?.state
  function blockedExecution(key) {
    return tx(() => {
      const row = fetch(key)
      return row?.state === 'blocked' && allowed(row.customer) && ['pending', 'applied'].includes(execution(row))
        ? view(row) : null
    })
  }
  function permission(row) {
    check(row && allowed(row.customer), '没有处理此工单的授权', 403)
  }
  function unlock(row, state, now) {
    if (row.leaseId) releaseResources(db, row.leaseId)
    write(
      `UPDATE orders SET state=?,holder=NULL,leaseId=NULL,until=NULL,needs='[]',waitId=NULL,
      updatedAt=? WHERE key=?`,
      state,
      now,
      row.key
    )
  }
  function recover(now) {
    const expired = one(
      `SELECT * FROM orders WHERE server=? AND expert=? AND state='running' AND until<=?`
    ).all(...scope, now)
    for (const row of expired) {
      unlock(row, uncertain(row.key) ? 'blocked' : 'queued', now)
      log(row.key, 'expired', now)
    }
  }
  function tx(fn) {
    return atomic(db, () => {
      const now = clock()
      check(Number.isSafeInteger(now) && now >= 0 && Number.isSafeInteger(now + leaseMs), '宿主时钟无效')
      recover(now)
      return fn(now)
    })
  }
  function held(claim, now) {
    const row = fetch(claim?.order?.key ?? '')
    check(
      row?.state === 'running' &&
        row.leaseId === claim.leaseId &&
        row.holder === claim.worker &&
        row.revision === claim.order.revision &&
        row.until > now,
      stale,
      409
    )
    return row
  }
  function running(claim, now, verifyResources = false) {
    const row = held(claim, now)
    permission(row)
    if (verifyResources) {
      const needs = JSON.parse(row.needs)
      const holds = one('SELECT name,until FROM order_resource_holds WHERE leaseId=?').all(row.leaseId)
      check(holds.length === needs.length && holds.every(h => h.until === row.until && needs.includes(h.name)),
        '资源租约已变化', 409)
    }
    return row
  }
  function revision({ key, revision }) {
    const row = fetch(key)
    check(row && row.revision === revision, stale, 409)
    permission(row)
    return row
  }
  function intake(message, request, duplicateOf) {
    return tx((now) => {
      const previous = mail(message.id)
      if (previous) {
        const row = fetch(previous.key)
        permission(row)
        return { duplicate: true, order: view(row) }
      }
      const { orderId, action } = request
      const prior = find(message.from, orderId)
      const key = prior?.key ?? randomUUID()
      check(allowed(message.from), '未授权的发件人', 403)
      if (action === 'create') {
        if (prior) {
          check(
            prior.channel === message.channel && duplicateOf === prior.originalId,
            '此业务编号已经存在，请核实后显式改单',
            409
          )
        } else {
          const version = readHandbook(db, expert).version
          write(
            `INSERT INTO orders(key,server,expert,customer,orderId,channel,originalId,inputId,
            handbook,state,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,'queued',?,?)`,
            key,
            ...scope,
            message.from,
            orderId,
            message.channel,
            message.id,
            message.id,
            version,
            now,
            now
          )
        }
      } else {
        check(
          prior && prior.channel === message.channel && prior.revision === request.revision,
          '原工单、频道或版本不匹配',
          409
        )
        const executed = execution(prior) === 'applied'
        const replacing = executed && action === 'revise'
        check(
          !['ready', 'sent', 'cancelled'].includes(prior.state) &&
            (prior.state !== 'blocked' || replacing) && !uncertain(key),
          '已有交付承诺或待核实的执行结果，请先核对原单',
          409
        )
        if (action === 'resume') {
          check(prior.state === 'waiting' && request.waitId === prior.waitId, '等待编号已失效', 409)
          unlock(prior, 'queued', now)
          write('UPDATE orders SET confirmation=? WHERE key=?', message.id, key)
        } else {
          check(
            (!executed || replacing) &&
              !one("SELECT 1 FROM order_effects WHERE key=? AND state='applied' AND step<>?").get(key, executionStep),
            '该单存在已生效的操作，请另立变更单',
            409
          )
          unlock(prior, action === 'cancel' ? 'cancelled' : 'queued', now)
          write(
            `UPDATE orders SET revision=revision+1,inputId=?,checkpoint=NULL,confirmation=NULL,
            author=NULL,result=NULL,reviewer=NULL,reviewId=NULL WHERE key=?`,
            message.id,
            key
          )
        }
      }
      const row = fetch(key)
      const duplicate = action === 'create' && !!prior
      write(
        `INSERT INTO order_mail(server,expert,message,key,revision,action,sealed)
        VALUES(?,?,?,?,?,?,?)`,
        ...scope,
        message.id,
        key,
        row.revision,
        action,
        JSON.stringify(message.sealed)
      )
      log(key, duplicate ? 'redelivery' : action, now)
      return { duplicate, order: view(row) }
    })
  }

  let refused = null
  function claim({ worker, needs, quota, key } = {}) {
    check(id(worker), '需要工蜂编号')
    check(Array.isArray(needs) && needs.length <= 16, '需要明确资源清单')
    return tx((now) => {
      refused = null
      const row = one(`SELECT * FROM orders WHERE server=? AND expert=? AND state='queued'
        AND (? IS NULL OR key=?) ORDER BY updatedAt,rowid`)
        .iterate(...scope, key ?? null, key ?? null)
        .find((item) => allowed(item.customer))
      if (!row) return null
      const leaseId = randomUUID()
      const until = now + leaseMs
      const grant = reserveResources(db, { leaseId, needs, until, quota, now })
      if (!grant.ok) {
        refused = grant.reason
        return null
      }
      write(
        `UPDATE orders SET state='running',holder=?,leaseId=?,until=?,needs=?,updatedAt=? WHERE key=?`,
        worker,
        leaseId,
        until,
        JSON.stringify([...new Set(needs)]),
        now,
        row.key
      )
      log(row.key, 'claim', now)
      return { order: view(fetch(row.key)), leaseId, until, worker }
    })
  }
  function renew(claim) {
    return tx((now) => {
      const row = running(claim, now)
      const until = now + leaseMs
      check(renewResources(db, row.leaseId, until, now) === JSON.parse(row.needs).length, '资源已释放', 409)
      write('UPDATE orders SET until=? WHERE key=?', until, row.key)
      return until
    })
  }
  // Save only a bounded public projection on a successful, local, one-shot
  // execution. No migration, transcript or reminder for ordinary orders.
  function saveFormation(row,executionId,decision) {
    db.exec(`CREATE TABLE IF NOT EXISTS order_formations(
      key TEXT NOT NULL REFERENCES orders(key),revision INTEGER NOT NULL,
      executionId TEXT NOT NULL, decision TEXT NOT NULL, PRIMARY KEY(key,revision)) STRICT`)
    write('INSERT INTO order_formations VALUES (?,?,?,?)',row.key,row.revision,executionId,JSON.stringify(decision))
  }
  function formations(orders) {
    if (!one("SELECT name FROM sqlite_master WHERE type='table' AND name='order_formations'").get())return []
    const current=new Map(orders.map(o=>[o.key,o]))
    const items=[]
    for(const f of one(`SELECT o.key,o.revision,o.updatedAt,o.customer,f.decision
      FROM orders o JOIN order_formations f ON f.key=o.key AND f.revision=o.revision
      JOIN order_effects e ON e.key=o.key AND e.revision=o.revision AND e.id=f.executionId
      WHERE o.server=? AND o.expert=? AND e.step=? AND e.state='applied' AND o.result IS NOT NULL
      AND o.state IN ('review','ready','sent','blocked') ORDER BY o.rowid`).iterate(...scope,executionStep)) {
      const item=current.get(f.key)
      if(item?.revision!==f.revision || item.updatedAt!==f.updatedAt || !allowed(f.customer))continue
      let d
      try {d=JSON.parse(f.decision)}catch{continue}
      if(!validDecision(d))continue
      items.push({key:f.key,revision:f.revision,updatedAt:f.updatedAt,mode:d.mode,shape:d.shape,
        reason:d.reason,generation:d.generation,acceptedExamples:d.acceptedExamples,roles:d.roles,
        links:d.links.map(({from,to,items})=>({from,to,items})),elapsedMs:d.elapsedMs,tokens:d.tokens})
    }
    return items
  }
  function finish(claim, action, sealed, executionId, decision=null) {
    return tx((now) => {
      // Revocation must stop new work but must never prevent returning capacity.
      const row = action === 'release' ? held(claim, now) : running(claim, now, executionId !== undefined)
      if (executionId !== undefined) {
        // Commit the matching pending intent, sealed output and review fence
        // together. A failed submit rolls back the applied mark as well.
        check(action === 'submit' && typeof sealed === 'string' && sealed.length, '缺少已密封的交付', 409)
        const applied = write(
          `UPDATE order_effects SET state='applied'
            WHERE key=? AND revision=? AND step=? AND id=? AND state='pending'`,
          row.key, row.revision, executionStep, executionId
        )
        check(applied.changes === 1, '本次执行记录已变化', 409)
        if(decision){
          check(validDecision(decision),'编队投影无效',409)
          saveFormation(row,executionId,decision)
        }
        log(row.key, 'applied', now)
      }
      const pendingEffect = uncertain(row.key)
      check(!pendingEffect || action === 'release', '有待核实的执行结果', 409)
      if (action === 'wait') {
        releaseResources(db, row.leaseId)
        write(
          `UPDATE orders SET state='waiting',waitId=?,holder=NULL,leaseId=NULL,until=NULL,needs='[]',
          checkpoint=?,confirmation=NULL,updatedAt=? WHERE key=?`,
          randomUUID(),
          sealed,
          now,
          row.key
        )
      } else if (action === 'submit') {
        unlock(row, 'review', now)
        write(
          'UPDATE orders SET author=?,result=?,reviewId=?,reviewer=NULL WHERE key=?',
          row.holder,
          sealed,
          randomUUID(),
          row.key
        )
      } else {
        unlock(row, pendingEffect ? 'blocked' : 'queued', now)
      }
      log(row.key, action, now)
      const current = fetch(row.key)
      return action === 'submit' ? { ...view(current), reviewId: current.reviewId } : view(current)
    })
  }

  function review(command, accept) {
    return tx((now) => {
      const row = revision(command)
      check(
        row.state === 'review' &&
          !!row.reviewId &&
          row.reviewId === command.reviewId &&
          id(command.reviewer) &&
          command.reviewer !== row.author,
        '交付需要独立复核',
        409
      )
      // Returning an already executed revision is a human decision point.
      // Retain its sealed evidence, but do not let even a different runtime
      // pick it up from the ordinary queue.
      const manual = !accept && execution(row) === 'applied'
      write(
        `UPDATE orders SET state=?,reviewer=?,updatedAt=?,
        result=CASE WHEN ? THEN result ELSE NULL END WHERE key=?`,
        accept ? 'ready' : manual ? 'blocked' : 'queued',
        command.reviewer,
        now,
        Number(accept || manual),
        row.key
      )
      log(row.key, accept ? 'accept' : 'return', now)
      return view(fetch(row.key))
    })
  }
  function delivered(key, replyId) {
    return tx((now) => {
      const row = fetch(key)
      if (row?.state === 'sent' && row.replyId === replyId) return
      check(row?.state === 'ready', '工单未通过验收', 409)
      write("UPDATE orders SET state='sent',replyId=?,updatedAt=? WHERE key=?", replyId, now, key)
      log(key, 'sent', now)
    })
  }
  function experience(command) {
    return tx((now) => {
      const row = revision(command)
      check(
        ['ready', 'sent'].includes(row.state) && row.author === command.worker,
        '请核对已验收的交付和作者',
        403
      )
      return proposeLesson(db, {
        expert,
        orderId: row.key,
        revision: row.revision,
        worker: row.author,
        lesson: command.lesson,
        now,
      })
    })
  }
  function decideLesson({ id, reviewer, accept }) {
    return tx((now) => {
      const proposal = inspectLesson(db, expert, id)
      const row = revision({ key: proposal.orderId, revision: proposal.revision })
      check(['ready', 'sent'].includes(row.state) && row.author !== reviewer, '工艺复核人无效', 403)
      return reviewLesson(db, { expert, id, reviewer, accept, now })
    })
  }

  // An external tool has to honor the supplied business ID. A lost receipt
  // leaves an unresolved intent, never a reason to automatically run it again.
  function beginEffect(claim, step) {
    check(typeof step === 'string' && (opaque.test(step) || step === executionStep), '请给出非敏感步骤标识')
    return tx((now) => {
      const row = running(claim, now)
      const { key, revision } = row
      const prior = one('SELECT id,state FROM order_effects WHERE key=? AND revision=? AND step=?').get(
        key,
        revision,
        step
      )
      if (prior?.state === 'applied') {
        if (step === executionStep) {
          unlock(row, 'blocked', now)
          log(key, 'blocked', now)
          return { id: prior.id, duplicate: true, order: view(fetch(key)) }
        }
        return { id: prior.id, duplicate: true }
      }
      check(!uncertain(key), '先核实未决操作', 409)
      const id = prior?.id ?? randomUUID()
      write(
        `INSERT INTO order_effects(key,revision,step,id,state) VALUES(?,?,?,?,'pending')
        ON CONFLICT(key,revision,step) DO UPDATE SET state='pending',attempt=attempt+1`,
        key,
        revision,
        step,
        id
      )
      log(key, 'intent', now)
      return { id, duplicate: false }
    })
  }
  function finishEffect(claim, id, ok) {
    return tx((now) => {
      if (!ok) {
        // recover() may have just fenced this turn on expiry. Throwing
        // from held() here would roll back the recovery and its release.
        const current = fetch(claim.order.key)
        if (current?.state === 'blocked' && current.revision === claim.order.revision &&
          one(`SELECT 1 FROM order_effects
            WHERE key=? AND revision=? AND step=? AND id=? AND state='pending'`)
            .get(current.key, current.revision, executionStep, id)) return
      }
      const row = ok ? running(claim, now) : held(claim, now)
      if (ok) {
        const result = write(
          "UPDATE order_effects SET state='applied' WHERE id=? AND key=? AND revision=? AND state='pending'",
          id,
          row.key,
          row.revision
        )
        check(result.changes === 1, '执行记录已变化', 409)
      } else unlock(row, 'blocked', now)
      log(row.key, ok ? 'applied' : 'uncertain', now)
    })
  }
  function pending(command) {
    return tx(() => {
      const row = revision(command)
      check(row.state === 'blocked', '工单未在等待对账', 409)
      const intent = one(
        "SELECT id,step,attempt FROM order_effects WHERE key=? AND revision=? AND state='pending'"
      ).get(row.key, row.revision)
      check(intent, '没有可核实的操作', 409)
      return { ...intent }
    })
  }
  function resolve(command, id, attempt, state) {
    return tx((now) => {
      const row = revision(command)
      check(row.state === 'blocked' && ['applied', 'absent'].includes(state), '仍需确认实际执行结果', 409)
      const change = write(
        "UPDATE order_effects SET state=? WHERE key=? AND revision=? AND id=? AND attempt=? AND state='pending'",
        state,
        row.key,
        row.revision,
        id,
        attempt
      )
      check(change.changes === 1, '对账结果已变化', 409)
      // A known execution without an independently reviewable result must
      // never run again. Only a confirmed absence permits a fresh attempt.
      unlock(row, execution(row) === 'applied' ? 'blocked' : 'queued', now)
      log(row.key, 'reconciled', now)
      return view(fetch(row.key))
    })
  }
  const listOrders = () => one('SELECT * FROM orders WHERE server=? AND expert=? ORDER BY rowid')
    .all(...scope).map(view)
  return {
    fetch,
    find,
    permission,
    mail,
    intake,
    claim,
    renew,
    finish,
    review,
    delivered,
    experience,
    decideLesson,
    beginEffect,
    blockedExecution,
    finishEffect,
    pending,
    resolve,
    running: (claim, verifyResources) => tx((now) => running(claim, now, verifyResources)),
    denial: () => refused,
    handbook: (version) => readHandbook(db, expert, version),
    acked: (message) =>
      write('UPDATE order_mail SET acked=1 WHERE server=? AND expert=? AND message=?', ...scope, message),
    unacked: () =>
      one('SELECT message,key FROM order_mail WHERE server=? AND expert=? AND acked=0').all(...scope),
    list: () => tx(listOrders),
    snapshot: () => tx((now) => ({ generatedAt: now, orders: listOrders(), resources: resourceSnapshot(db, now) })),
    events: (key) => {
      permission(fetch(key))
      return one('SELECT seq,revision,action,at FROM order_events WHERE key=? ORDER BY seq').all(key)
    },
    resources: () => resourceSnapshot(db, clock()),
    formations,
  }
}
