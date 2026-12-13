import { Component, type ErrorInfo, type ReactNode } from 'react'

/** Evita la pantalla en blanco si algo falla al dibujar. No muestra detalles técnicos al usuario. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ui-error', error.message, info.componentStack)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="shell" role="alert">
        <main className="content">
          <h1>Algo salió mal</h1>
          <p>Ocurrió un error inesperado. Tus acciones pendientes sin conexión siguen guardadas.</p>
          <button className="btn" onClick={() => window.location.reload()}>
            Recargar
          </button>
        </main>
      </div>
    )
  }
}
