// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  signUp: vi.fn(() => Promise.resolve({ data: { session: null }, error: null })),
  getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
  onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: () => {} } } })),
}))
vi.mock('../src/lib/supabase', () => ({ supabase: { auth }, isSupabaseConfigured: true }))

import { AuthProvider, useAuth } from '../src/lib/auth'
import { LEGAL_VERSION } from '../src/lib/legal'

afterEach(cleanup)

describe('registro', () => {
  it('pide que el enlace del correo vuelva a la misma dirección de la app, no a localhost', async () => {
    let result: string | null = 'sin llamar'
    function Probe() {
      const { signUp } = useAuth()
      return <button onClick={async () => (result = await signUp(' ana@example.com ', 'secreta123', ' Ana '))}>ir</button>
    }
    const { getByText } = render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    )
    getByText('ir').click()
    await waitFor(() => expect(auth.signUp).toHaveBeenCalled())
    expect(auth.signUp).toHaveBeenCalledWith({
      email: 'ana@example.com',
      password: 'secreta123',
      options: { data: { full_name: 'Ana', terms_version: LEGAL_VERSION, terms_accepted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) }, emailRedirectTo: window.location.origin },
    })
    await waitFor(() => expect(result).toMatch(/Revisa tu correo/))
  })
})
