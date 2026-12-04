# Mis recorridos

Registrador de caminatas para el teléfono: mapa satelital (Esri) con calles y lugares, ruta en vivo, historial, exportación a GPX e imagen PNG, e importación de GPX.

- Todo corre en el navegador (HTML + JS). Sin servidor, sin cuentas, sin analíticas.
- Tu ubicación y tus caminatas se guardan solo en el `localStorage` de tu teléfono.
- Las únicas conexiones de red son los mosaicos del mapa (Esri / OpenStreetMap).
- Se puede instalar como PWA («Agregar a la pantalla principal»).
- Leaflet 1.9.4 incluido en `vendor/` (licencia BSD-2).

Limitación: en iPhone (y algunos Android) el GPS se detiene si se bloquea la pantalla o se cambia de app. Dejá la app abierta y la pantalla encendida (la app pide Wake Lock).
