# QSS Communication — página comercial independiente

Sitio estático sin dependencias ni credenciales, diseñado para **https://qssp.vorantheus.com/**. La aplicación operativa sigue en https://qssc.vorantheus.com/.

## Desarrollo
```sh
cd marketing
python3 -m http.server 8080
```
Visitar http://localhost:8080. En Vercel, proyecto independiente, Root Directory `marketing`, Framework Preset Other, sin build ni dependencias, Output Directory `.`. No modificar el proyecto de la aplicación.

## Contenido y alcance
- Capacidades basadas en README.md, docs/ROADMAP.md y docs/PRODUCCION.md de Vickias. No se publican precios finales, métricas de clientes ni garantías de integraciones.
- Las vistas de producto y valores son ejemplos ilustrativos; no usan datos reales.
- Las llamadas comerciales dirigen al formulario público de Vorantheus, WhatsApp comercial y correo publicado. No se recaban datos en esta landing.
- Imágenes: logotipo oficial del repositorio, fotografía ilustrativa generada para la página.
- Antes del lanzamiento comercial, confirmar plan de hosting, dominio/DNS, disponibilidad de funciones, textos legales y canales de contacto.
