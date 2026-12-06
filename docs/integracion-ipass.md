# Integración iPass ↔ Cashless (contrato v1)

Este documento es el acuerdo entre los dos sistemas. **El lado de cashless ya lo cumple** (con pruebas). El lado de
iPass se implementa en su propio repositorio siguiendo esto al pie de la letra. Si algo tiene que cambiar, se cambia
primero aquí.

## Idea general

- Cashless sigue pudiendo crear **eventos propios** (de organizadores que no venden con iPass).
- Un evento de iPass aparece en cashless **solo si en iPass se marca "Usa cashless"**.
- **1 evento de iPass = 1 evento de cashless**, con todas sus funciones (fechas) adentro. Una misma manilla sirve
  para todas las fechas del evento (ej. los 3 días de Carnaval).
- **Canje**: en un punto de canje se lee el QR de la entrada de iPass, cashless le pregunta a iPass si es válida y
  entrega una manilla a esa persona (con su nombre y carnet). Una entrada se canjea una sola vez por evento.

## Configuración (variables de entorno)

| Dónde | Variable | Valor |
|---|---|---|
| Cashless | `IPASS_URL` | URL del panel de iPass, ej. `https://ticketera-panel.proshop.lat` |
| Cashless | `IPASS_SECRET` | Clave compartida (64 caracteres al azar) |
| iPass (panel) | `CASHLESS_URL` | `https://cashless.proshop.lat` |
| iPass (panel) | `CASHLESS_SECRET` | **La misma** clave que `IPASS_SECRET` |

Generar la clave: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## 1. iPass → Cashless: aviso de evento (webhook)

Cuando en iPass un evento con "Usa cashless" se **publica, cambia, se cancela, o se le quita "Usa cashless"**,
iPass envía:

```
POST {CASHLESS_URL}/api/integracion/ipass/eventos
Content-Type: application/json
X-Ipass-Fecha: 1765000000000            (milisegundos, hora actual)
X-Ipass-Firma: sha256=<hex>             (HMAC-SHA256 con CASHLESS_SECRET de: X-Ipass-Fecha + "." + cuerpo exacto)
```

Cuerpo (el **evento**, siempre completo; los campos marcados `?` pueden ser `null`):

```json
{
  "id": "clx123...",                  // Event.id de iPass
  "titulo": "Carnaval 2027",
  "estado": "PUBLISHED",              // DRAFT | PENDING_REVIEW | PUBLISHED | CANCELLED
  "cashless": true,                   // "Usa cashless"
  "moneda": "BOB",                    // Organization.currency
  "organizador": { "id": "org1", "nombre": "Andes Live" },
  "funciones": [
    { "id": "ses1", "inicio": "2027-02-13T20:00:00.000Z", "fin": "2027-02-14T04:00:00.000Z?",
      "recinto": "Arena Pampa", "ciudad": "Santa Cruz?", "cancelada": false }
  ],
  "tiposEntrada": [                   // TicketType del evento (todos, aunque estén agotados u ocultos)
    { "id": "tt1", "nombre": "General" },
    { "id": "tt2", "nombre": "VIP" }
  ]
}
```

Respuesta de cashless:
- `200 {"ok":true,"eventoId":12,"accion":"creado"|"actualizado"|"sin cambios"|"ignorado"}`
- `401` firma inválida o fecha con más de 5 minutos de diferencia → **no reintentar** (revisar la clave/hora).
- `400` cuerpo inválido → no reintentar.
- `5xx` o sin respuesta → **reintentar** (ej. a 1, 5 y 30 minutos). El aviso es idempotente: mandar el mismo dos
  veces no duplica nada.

Qué hace cashless:
- Si no existe y `cashless:true` y no está cancelado → **crea** el evento (nombre = título, lugar = recinto y ciudad
  de la primera función, moneda: `BOB` → `Bs`), con los administradores asignados. Lo que llega de iPass no se puede
  editar en cashless (nombre, lugar, fechas); la configuración propia de cashless (puntos, productos, tipos,
  operadores, políticas) sí.
- Si ya existe → **actualiza** nombre, lugar, fechas y estado.
- `cashless:false` o `CANCELLED` → el evento queda marcado así en cashless; **nunca se borra** (puede tener saldo).
  Si no tiene movimientos y está abierto, se cierra.
- Un evento nunca visto con `cashless:false` → `ignorado`.
- `tiposEntrada` → crea en ese evento un **tipo de cliente** por cada tipo de entrada (mismo nombre, sin límites ni
  crédito; el administrador los pone en cashless). Si ya había uno creado a mano con ese nombre, se vincula y
  conserva sus reglas. Si en iPass cambia el nombre, cambia en cashless (por el `id`). Si un tipo ya no viene, queda
  marcado «ya no está en iPass» y **no se borra**. En cashless esos tipos no se renombran ni se quitan.
  Cada fecha de iPass tiene sus propios tipos: los que tienen el **mismo nombre** (sin distinguir mayúsculas) se
  juntan en un solo tipo de cliente. El canje busca el tipo por nombre (`tipoEntrada`), así que no hace falta el id.
  Si el campo no viene (o es `null`), los tipos de cliente no se tocan. La lista de sincronizar (sección 2) usa el
  mismo formato de evento, así que también debe traer `tiposEntrada`.

## 2. Cashless → iPass: lista de eventos (sincronizar)

Para la primera carga y por si algún aviso se perdió (botón "Sincronizar con iPass" en cashless):

```
GET {IPASS_URL}/api/integracion/cashless/eventos
Authorization: Bearer {IPASS_SECRET}
```

Respuesta `200`: `{ "eventos": [ <evento>, ... ] }` con el **mismo formato** del aviso, de todos los eventos que
tienen "Usa cashless" (incluidos los cancelados de los últimos 90 días). `401` si la clave no coincide.

## 3. Cashless → iPass: validar una entrada para el canje

```
GET {IPASS_URL}/api/integracion/cashless/entradas/{codigo}?evento={id del evento en iPass}
Authorization: Bearer {IPASS_SECRET}
```

`{codigo}` es lo que se leyó del QR de la entrada (el código de iPass o la URL completa, codificada con
`encodeURIComponent`; iPass la interpreta como en la puerta).

Respuesta `200`:

```json
{
  "valida": true,
  "codigo": "AB12C-D34EF",            // código canónico de la entrada
  "motivo": null,                     // si valida=false: "Anulada", "Otro evento", "No pagada", "No existe"...
  "titular": { "nombre": "Juan Pérez", "doc": "1234567 LP?", "email": "juan@correo.com?" },
  "tipoEntrada": "VIP",               // TicketType.name
  "funcion": { "id": "ses1", "inicio": "2027-02-13T20:00:00.000Z" }
}
```

- Una entrada de **otro evento** responde `valida:false, motivo:"Otro evento"`.
- `404 {"valida":false,"motivo":"No existe"}` si el código no es de iPass. `401` clave incorrecta.
- iPass **no** marca nada al responder: el canje no cuenta como ingreso. El "una entrada = una manilla" lo controla
  cashless.

Qué hace cashless con la respuesta: activa la manilla con nombre y carnet del titular, el tipo de cliente con el
**mismo nombre que el tipo de entrada** (si existe en el evento de cashless; así "VIP" puede traer crédito incluido) y
guarda el código de la entrada en la manilla.

## Pendiente para una versión 2 (no en v1)

- Pasar los **ingresos** de la entrada al chip de la manilla (multi-día) → junto con el modo offline del chip.
- Que iPass muestre en la entrada del comprador el saldo de su manilla.
