# RotaFlow — Rutas de Entrega con Memoria de Tráfico (PWA)

Aplicación web progresiva (PWA) para crear y optimizar rutas de entrega en Brasil a partir de capturas de pantalla, con memoria semanal de días y horarios pico de tráfico.

## Funciones principales

- **Lectura de capturas (OCR híbrido)**: arrastra imágenes, toma fotos desde el móvil o pega con `Ctrl+V`. Usa `Tesseract.js` (`por+spa`) gratis en el navegador, con opción de activar Gemini Vision u OpenAI Vision en *Ajustes*.
- **Formato Brasil + ViaCEP**: detecta `Rua`, `Av.`, `Al.`, `Tv.`, `Praça`, `Estr.`, `Rod.` y códigos `CEP`, con pantalla de revisión antes de agregar.
- **Mapas y rutas reales**: OpenStreetMap + Nominatim + OSRM (sin claves API obligatorias), con enlaces directos a **Google Maps** (por tramos si hay muchas paradas), **Waze** y **WhatsApp**.
- **3 modos de ruta**:
  - **Volver al inicio**: el punto de partida también es el punto final.
  - **Final en ruta**: termina en la última entrega más eficiente.
  - **Final específico**: permite elegir otra dirección de llegada.
- **Memoria semanal de tráfico (7×24)**: mapa de calor editable por día y hora, zonas/corredores pico, asesor de mejor hora de salida (`06:00`–`22:00`), registros reales y calibración automática.
- **Respaldo local**: todo se guarda en tu navegador (`localStorage`) con exportar/importar JSON.

## Cómo usar en el móvil

Abre la URL de GitHub Pages en Chrome (Android) o Safari (iPhone):
- **Android**: menú `⋮` → *Instalar app* o *Añadir a pantalla de inicio*.
- **iPhone**: botón *Compartir* → *Añadir a pantalla de inicio*.
