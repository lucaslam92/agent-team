-- 执行约束设计样例 V0.1。仅在空白临时 SQLite 中演练，不是上线迁移。
-- 所有写连接启用外键。此处只建执行侧索引，不包含完整 Core、Router、团队与 Outbox 表。
PRAGMA foreign_keys = ON;

CREATE TABLE binding (
  binding_id TEXT PRIMARY KEY NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('project', 'personal')),
  project_id TEXT,
  config_revision TEXT NOT NULL,
  snapshot_digest TEXT NOT NULL,
  CHECK ((scope = 'project' AND project_id IS NOT NULL AND length(project_id) > 0)
      OR (scope = 'personal' AND project_id IS NULL))
);

CREATE TABLE ticket_binding (
  ticket_id TEXT PRIMARY KEY NOT NULL,
  binding_id TEXT NOT NULL REFERENCES binding(binding_id),
  UNIQUE (ticket_id, binding_id)
);

-- 绑定写入后冻结。生产实现还要限制删除和 REPLACE，变更授权单独记账。
CREATE TRIGGER freeze_binding BEFORE UPDATE ON binding
BEGIN SELECT RAISE(ABORT, 'immutable binding'); END;
CREATE TRIGGER freeze_ticket_binding BEFORE UPDATE ON ticket_binding
BEGIN SELECT RAISE(ABORT, 'immutable ticket binding'); END;

-- 与 Core 聚合同一事务维护。仅索引业务执行权，运行清理由 run 和 resource_lock 跟踪。
CREATE TABLE assignment_ref (
  assignment_id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES ticket_binding(ticket_id),
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'ended')),
  UNIQUE (ticket_id, assignment_id)
);
CREATE UNIQUE INDEX one_active_assignment ON assignment_ref(ticket_id)
  WHERE state IN ('pending', 'running');

CREATE TABLE attempt (
  attempt_id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  task_revision INTEGER NOT NULL CHECK (task_revision > 0),
  plan_version INTEGER NOT NULL CHECK (plan_version > 0),
  active INTEGER NOT NULL CHECK (active IN (0,1)),
  FOREIGN KEY (ticket_id, assignment_id) REFERENCES assignment_ref(ticket_id, assignment_id),
  UNIQUE (ticket_id, assignment_id, attempt_id)
);
CREATE UNIQUE INDEX one_active_attempt ON attempt(ticket_id,task_id) WHERE active = 1;

-- Router 的运行按 evalId 另记，不使用此表。
CREATE TABLE run (
  run_id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  engine TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN
    ('launching','running','cancelling','unknown','succeeded','failed','cancelled')),
  session_ref TEXT,
  FOREIGN KEY (ticket_id, binding_id) REFERENCES ticket_binding(ticket_id, binding_id),
  FOREIGN KEY (ticket_id, assignment_id, attempt_id)
    REFERENCES attempt(ticket_id, assignment_id, attempt_id)
);
CREATE UNIQUE INDEX one_live_run ON run(attempt_id)
  WHERE state IN ('launching','running','cancelling','unknown');

CREATE TABLE resource_lock (
  resource_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES run(run_id),
  acquired_ms INTEGER NOT NULL
);

CREATE TABLE run_event (
  run_id TEXT NOT NULL REFERENCES run(run_id),
  event_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  digest TEXT NOT NULL,
  disposition TEXT NOT NULL CHECK (disposition IN
    ('pending','applied','stale','cleanup','quarantined')),
  PRIMARY KEY (run_id, event_id),
  UNIQUE (run_id, seq)
);

-- 当前身份检查的必要条件。宿主另查任务版本、授权、顺序和验收规则。
-- 只在同一写事务内查询并推进状态，不能把视图结果缓存到事务外。
CREATE VIEW eligible_worker_run AS
SELECT r.run_id, r.ticket_id, r.binding_id, r.assignment_id, r.attempt_id,
       t.task_id, t.task_revision, t.plan_version
FROM run r
JOIN assignment_ref a ON a.ticket_id = r.ticket_id AND a.assignment_id = r.assignment_id
JOIN attempt t ON t.attempt_id = r.attempt_id
WHERE a.state = 'running' AND t.active = 1 AND r.state = 'running';

CREATE TABLE effect (
  kind TEXT NOT NULL,
  op_key TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','claimed','unknown','done','cancelled','failed')),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  due_ms INTEGER NOT NULL,
  receipt_ref TEXT,
  PRIMARY KEY (kind, op_key)
);
CREATE INDEX due_effect ON effect(due_ms) WHERE state = 'queued';

-- 示意参数化领取。只有变更一行才获得本次执行权，提交事务后才能启动外部操作。
-- UPDATE effect SET state='claimed', generation=generation+1, attempts=attempts+1
-- WHERE kind=:kind AND op_key=:key AND state='queued' AND due_ms<=:now
-- RETURNING generation;
-- UPDATE effect SET state='done', receipt_ref=:receipt
-- WHERE kind=:kind AND op_key=:key AND state='claimed' AND generation=:generation;
-- claimed 超时只能转入对账。确认未发生或可幂等重放的操作才重新排队。
