import type { VercelRequest, VercelResponse } from '../_lib/http-types.js'
import documentAlerts from '../_lib/tasks/document-alerts.js'
import qssSync from '../_lib/tasks/qss-sync.js'
import retention from '../_lib/tasks/retention.js'
import sendNotifications from '../_lib/tasks/send-notifications.js'
import sendPush from '../_lib/tasks/send-push.js'

type Task = (req: VercelRequest, res: VercelResponse) => Promise<void> | void

/** Tareas programadas. Una sola función sirve las rutas /api/cron/<tarea> (el plan Hobby de Vercel limita a 12 funciones). */
export const TASKS: Record<string, Task> = {
  'document-alerts': documentAlerts,
  'send-notifications': sendNotifications,
  'qss-sync': qssSync,
  'send-push': sendPush,
  retention,
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const name = Array.isArray(req.query.task) ? req.query.task[0] : req.query.task
  const task = typeof name === 'string' && Object.hasOwn(TASKS, name) ? TASKS[name] : undefined
  if (!task) {
    res.setHeader('Cache-Control', 'no-store')
    res.status(404).json({ error: 'Tarea desconocida' })
    return
  }
  await task(req, res) // cada tarea valida CRON_SECRET por su cuenta
}
