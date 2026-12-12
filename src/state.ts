import { z } from 'zod'

export const keySchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,30}$/)
  .refine((k) => k !== 'lead', 'lead is reserved')
const text = z.string().trim().min(1)
const strings = (size: number, count = 24) => z.array(text.max(size)).max(count)
export const briefSchema = z
  .object({
    key: keySchema,
    title: text.max(180),
    goal: text.max(4000),
    exclude: z.string().max(2000).default(''),
    acceptance: strings(600, 12).min(1),
    mode: z.enum(['read', 'write']),
    paths: strings(512).default([]),
    // Absent on v0.1 briefs: a writer still requires an exclusive checkout.
    write_scopes: z.array(z.string().min(1).max(512)).max(24).optional(),
    refs: strings(512).default([]),
    canDelegate: z.boolean().default(false),
    quick: z.boolean().default(false),
    dependsOn: z.array(keySchema).max(24).default([]),
    model: text.max(128).optional(),
    targetBase: text.max(256).optional(),
    worktree: text.max(255).optional(),
  })
  .strict()
export const dispatchSchema = z.object({ briefs: z.array(briefSchema).min(1).max(10) }).strict()
const noteText = z.string().trim().max(6000)
export const notesSchema = z.object({
  scope: z.enum(['captain', 'crew']).default('captain'),
  note: noteText.optional(),
}).strict()
export const waitSchema = z.object({ seconds: z.number().int().min(1).max(3600).default(120) }).strict()
export const keyInput = z.object({ key: keySchema }).strict()
export const messageSchema = keyInput.extend({ text: text.max(8000) })
export const reviewSchema = keyInput.extend({ verdict: z.enum(['accept', 'revise']), note: text.max(2000) })
const prSchema = z
  .object({
    url: z
      .url()
      .max(1024)
      .refine((u) => /^https:\/\//i.test(u)),
    head: z.string().regex(/^(?:[\da-f]{40}|[\da-f]{64})$/i),
    base: text.max(256),
  })
  .strict()
export const reportSchema = z
  .object({
    state: z.enum(['working', 'final', 'needs_you']),
    summary: text.max(6000),
    artifacts: strings(512).default([]),
    question: text.max(2000).optional(),
    audience: z.enum(['parent', 'human']).optional(),
    pr: prSchema.optional(),
    outcome: z.enum(['changed', 'no-change']).optional(),
  })
  .strict()
  .refine((r) => r.state !== 'needs_you' || !!r.question, 'needs_you requires a concrete question')
export const proofSchema = z.object({
  seq: z.number().int().nonnegative(),
  turn: z.number().int(),
  tool: text,
  ok: z.boolean(),
  command: z.string().optional(),
  exit: z.number().int().optional(),
  pending: z.boolean().optional(),
})
export const taskSchema = z.object({
  brief: briefSchema,
  childId: text,
  parentId: text,
  depth: z.number().int().min(1),
  role: z.enum(['crew', 'subagent']),
  checkout: text,
  cwd: text,
  phase: z.enum(['draft', 'starting', 'working', 'review', 'blocked', 'done', 'stopped', 'uncertain']),
  published: z.boolean(),
  teamId: z.string().optional(),
  messageId: z.string().optional(),
  reason: z.string().optional(),
  epoch: z.number().int().nonnegative(),
  evidenceFrom: z.number().int().nonnegative(),
  lastSeq: z.number().int().nonnegative(),
  failedChecks: z.array(z.string()).default([]),
  lastChange: proofSchema.optional(),
  lastCheck: proofSchema.optional(),
  report: z
    .object({
      seq: z.number().int(),
      turn: z.number().int(),
      body: reportSchema,
      proof: z.array(proofSchema),
      answeredInCrew: z.boolean(),
    })
    .optional(),
  decision: z
    .object({
      id: text,
      question: text,
      audience: z.enum(['human', 'parent']),
      state: z.enum(['open', 'answered', 'declined']),
      answer: z.string().optional(),
    })
    .optional(),
  verified: z.object({ note: text, by: text, at: text, prHead: z.string().optional() }).optional(),
  terminal: z.object({ runId: text, reason: text }).optional(),
  humanReply: z.object({ turn: z.number().int(), summary: text, seq: z.number().int() }).optional(),
})
export const rootSchema = z.object({
  id: text,
  paused: z.boolean(),
  teamStarted: z.boolean(),
  // Optional so the existing v1 ledger can be read without migration.
  notes: z.object({ captain: noteText.optional(), crew: noteText.optional() }).optional(),
  tasks: z.array(taskSchema),
})
export type Brief = z.infer<typeof briefSchema>
export type Task = z.infer<typeof taskSchema>
export type Root = z.infer<typeof rootSchema>
export type Proof = z.infer<typeof proofSchema>
export const domainSpec = {
  name: 'capy_coordination',
  version: 1,
  tables: { roots: { valueSchema: rootSchema } },
}
export const blank = (id: string): Root => ({ id, paused: false, teamStarted: false, tasks: [] })
// A closing report is not proof that the last batch of native tools has stopped.
export const holdsWrite = (t: Task) =>
  t.brief.mode === 'write' &&
  (['starting', 'working', 'uncertain'].includes(t.phase) ||
    (t.published && !t.terminal && ['review', 'blocked'].includes(t.phase)))
export function fail(message: string): never {
  throw new Error(`Capy: ${message}`)
}
export function getTask(r: Root, key: string): Task {
  return r.tasks.find((t) => t.brief.key === key) ?? fail(`unknown task: ${key}`)
}
export const timestamp = () => new Date().toISOString()

/** Serializes admission/short state transitions, never a model run or human wait. */
export class Serial {
  tail: Promise<unknown> = Promise.resolve()
  run<T>(f: () => Promise<T> | T): Promise<T> {
    const next = this.tail.then(f)
    this.tail = next.catch(() => {})
    return next
  }
}
export class Ledger {
  table: any
  constructor(table: any) {
    this.table = table
  }
  read(id: string): Root {
    return this.table.get(id) ?? blank(id)
  }
  async save(row: Root) {
    await this.table.put(row.id, rootSchema.parse(row))
  }
  async change(id: string, fn: (row: Root) => void) {
    const row = structuredClone(this.read(id))
    fn(row)
    await this.save(row)
    return row
  }
  async task(id: string, key: string, fn: (t: Task) => void) {
    return this.change(id, (r) => fn(getTask(r, key)))
  }
  all(): Root[] {
    return Array.from(this.table.entries(), (entry: any) => entry[1])
  }
}
