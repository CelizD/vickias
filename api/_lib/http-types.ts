// Tipos mínimos de la petición y la respuesta de las funciones de Vercel.
// Se declaran aquí (en vez de depender de @vercel/node) para no arrastrar sus dependencias, que solo se usan en desarrollo.
import type { IncomingMessage, ServerResponse } from 'node:http'

export type VercelRequest = IncomingMessage & {
  query: Record<string, string | string[] | undefined>
  cookies: Record<string, string | undefined>
  body: any
}

export type VercelResponse = ServerResponse & {
  send: (body: any) => VercelResponse
  json: (body: any) => VercelResponse
  status: (statusCode: number) => VercelResponse
  redirect: (statusOrUrl: string | number, url?: string) => VercelResponse
}
