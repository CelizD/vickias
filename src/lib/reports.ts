import {
  INCIDENT_KINDS, INCIDENT_SEVERITIES, INCIDENT_STATUSES, INVOICE_STATUS_LABEL, PO_STATUS_LABEL, QUOTE_STATUS_LABEL,
  complianceSummary, listCompanies, listContracts, listIncidents, listInvoices, listPurchaseOrders, listQuotes, listWorkRatings, listWorkRequests,
} from './api'
import { WORK_PRIORITY_LABEL, WORK_STATUS_LABEL } from './types'
import type { CsvValue } from './csv'

export interface ReportData { headers: string[]; rows: CsvValue[][]; /** Posición de la columna de fecha (AAAA-MM-DD…) para filtrar por rango. */ dateColumn: number | null }
export interface ReportDef { key: string; label: string; description: string; load: (tenantId: string) => Promise<ReportData> }

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '')

/** Horas entre entrada y salida, con 2 decimales; vacío si falta una o la salida es anterior. */
export function hoursOnSite(checkIn: string | null, checkOut: string | null): number | null {
  if (!checkIn || !checkOut) return null
  const ms = new Date(checkOut).getTime() - new Date(checkIn).getTime()
  if (!Number.isFinite(ms) || ms < 0) return null
  return Math.round((ms / 3_600_000) * 100) / 100
}

/** Conserva las filas cuya fecha (primeros 10 caracteres) cae en [from, to]; filas sin fecha se excluyen si hay filtro. */
export function filterByDate(rows: CsvValue[][], column: number | null, from: string, to: string): CsvValue[][] {
  if (column === null || (!from && !to)) return rows
  return rows.filter((r) => {
    const d = typeof r[column] === 'string' ? (r[column] as string).slice(0, 10) : ''
    if (!d) return false
    return (!from || d >= from) && (!to || d <= to)
  })
}

export const REPORTS: ReportDef[] = [
  {
    key: 'cumplimiento', label: 'Cumplimiento documental', description: 'Estado de los documentos requeridos por proveedor.',
    async load(t) {
      const [sum, companies] = await Promise.all([complianceSummary(t), listCompanies(t)])
      const names = new Map(companies.map((c) => [c.id, c.name]))
      return {
        headers: ['Proveedor', 'Requeridos', 'Vigentes', 'Por vencer', 'Vencidos', 'Faltantes', 'En revisión', 'Rechazados', 'Cumple'],
        rows: sum.map((s) => [names.get(s.company_id) ?? '', s.total, s.ok, s.expiring, s.expired, s.missing, s.pending, s.rejected, s.compliant]),
        dateColumn: null,
      }
    },
  },
  {
    key: 'trabajos', label: 'Trabajos y horas en sitio', description: 'Trabajos con estado, responsable y horas entre entrada y salida.',
    async load(t) {
      const works = await listWorkRequests(t)
      return {
        headers: ['Fecha de alta', 'Trabajo', 'Proveedor', 'Prioridad', 'Estado', 'Asignado a', 'Vence', 'Entrada', 'Salida', 'Horas en sitio'],
        rows: works.map((w) => [day(w.created_at), w.title, w.company_name, WORK_PRIORITY_LABEL[w.priority], WORK_STATUS_LABEL[w.status], w.assignee_name ?? '', w.due_on ?? '',
          w.check_in_at ?? '', w.check_out_at ?? '', hoursOnSite(w.check_in_at, w.check_out_at)]),
        dateColumn: 0,
      }
    },
  },
  {
    key: 'incidentes', label: 'Incidentes y accidentes', description: 'Incidentes con tipo, gravedad y estado.',
    async load(t) {
      const rows = await listIncidents(t)
      return {
        headers: ['Fecha', 'Título', 'Tipo', 'Gravedad', 'Estado', 'Proveedor', 'Lugar', 'Reportó'],
        rows: rows.map((i) => [day(i.occurred_at), i.title, INCIDENT_KINDS[i.kind], INCIDENT_SEVERITIES[i.severity], INCIDENT_STATUSES[i.status], i.company_name ?? '', i.location, i.reporter]),
        dateColumn: 0,
      }
    },
  },
  {
    key: 'evaluaciones', label: 'Evaluaciones de proveedores', description: 'Calificaciones de calidad, puntualidad y seguridad por trabajo.',
    async load(t) {
      const rows = await listWorkRatings(t)
      return {
        headers: ['Fecha', 'Trabajo', 'Proveedor', 'Calidad', 'Puntualidad', 'Seguridad', 'Comentario'],
        rows: rows.map((r) => [day(r.created_at), r.title, r.company_name, r.quality, r.punctuality, r.safety, r.comment]),
        dateColumn: 0,
      }
    },
  },
  {
    key: 'contratos', label: 'Contratos', description: 'Contratos con vigencia, monto y órdenes ligadas.',
    async load(t) {
      const rows = await listContracts(t)
      return {
        headers: ['Inicio', 'Fin', 'Contrato', 'Número', 'Proveedor', 'Estado', 'Monto', 'Moneda', 'Órdenes', 'Total en órdenes'],
        rows: rows.map((c) => [c.start_date, c.end_date, c.title, c.number, c.company_name, c.status === 'active' ? 'Activo' : 'Terminado', c.amount, c.currency, c.orders, c.ordered_total]),
        dateColumn: 0,
      }
    },
  },
  {
    key: 'ordenes', label: 'Órdenes de compra', description: 'Órdenes con proveedor, contrato, monto y estado.',
    async load(t) {
      const rows = await listPurchaseOrders(t)
      return {
        headers: ['Fecha', 'Número', 'Proveedor', 'Contrato', 'Descripción', 'Monto', 'Moneda', 'Estado'],
        rows: rows.map((o) => [o.issued_on, o.number, o.company_name, o.contract_title ?? '', o.description, o.amount, o.currency, PO_STATUS_LABEL[o.status]]),
        dateColumn: 0,
      }
    },
  },
  {
    key: 'cotizaciones', label: 'Cotizaciones', description: 'Cotizaciones con monto, estado y motivo de decisión.',
    async load(t) {
      const rows = await listQuotes(t)
      return {
        headers: ['Fecha', 'Título', 'Proveedor', 'Monto', 'Moneda', 'Válida hasta', 'Estado', 'Nota de decisión'],
        rows: rows.map((q) => [day(q.created_at), q.title, q.company_name, q.amount, q.currency, q.valid_until ?? '', QUOTE_STATUS_LABEL[q.status], q.decision_note]),
        dateColumn: 0,
      }
    },
  },
  {
    key: 'facturas', label: 'Facturas', description: 'Facturas con monto, vencimiento, estado y pago.',
    async load(t) {
      const rows = await listInvoices(t)
      const today = new Date().toISOString().slice(0, 10)
      return {
        headers: ['Emisión', 'Número', 'Proveedor', 'Orden', 'Monto', 'Moneda', 'Vence', 'Estado', 'Vencida', 'Pagada el'],
        rows: rows.map((i) => [i.issued_on, i.number, i.company_name, i.po_number ?? '', i.amount, i.currency, i.due_on ?? '', INVOICE_STATUS_LABEL[i.status],
          i.status === 'approved' && i.due_on !== null && i.due_on < today, day(i.paid_at)]),
        dateColumn: 0,
      }
    },
  },
]
