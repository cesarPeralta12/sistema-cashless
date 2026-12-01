# Sistema Cashless

Sistema cashless independiente con manillas NFC: servidor (Node.js + Express) y base de datos PostgreSQL. La pantalla web está en `public/index.html` y se comunica con la API en `/api`.

## Qué hace el servidor

- Guarda manillas, saldos, movimientos, puntos de consumo, usuarios y configuración en PostgreSQL. Es la única fuente de verdad del saldo.
- Cada operación de dinero (recarga, cobro, devolución, traspaso) corre en una transacción y bloquea la manilla mientras se actualiza, así dos cobros simultáneos nunca dejan el saldo en negativo.
- Un cobro reenviado por corte de conexión (misma clave `idem`) se registra una sola vez.
- Los montos se guardan en centavos enteros.
- Revisa el permiso del perfil en cada acción (Administrador, Supervisor, Caja / Recepción, Punto de consumo, Contador).
- Crea las tablas solo al arrancar si no existen.

## Inicio de sesión

- Administrador, Supervisor y Contador entran con **contraseña** (mínimo 8 caracteres).
- Caja / Recepción y Punto de consumo entran con **PIN** (4 a 6 números).
- 5 intentos fallidos bloquean al usuario 15 minutos. El Administrador lo desbloquea asignándole una clave nueva.
- La sesión dura 12 horas y se guarda en una cookie HttpOnly. Las claves se guardan cifradas (scrypt).
- La contraseña inicial del Administrador se define con la variable `ADMIN_PASSWORD` (solo se aplica si aún no tiene contraseña). Los demás usuarios reciben su clave desde **Configuración → Usuarios y permisos**.

## Anulaciones, turnos y exportación

- **Anular un cobro** (Administrador o Supervisor, desde Reportes): exige un motivo, devuelve el saldo a la manilla y queda registrado. Un cobro solo se puede anular una vez.
- **Turno de caja** (Caja / Recepción; opcional para el Administrador, desde Recargas): se abre con el efectivo inicial; las recargas y devoluciones quedan asociadas al turno; al cerrar se declara el efectivo contado y se calcula la diferencia. Cuenta como efectivo todo método de recarga cuyo nombre contenga "efectivo". El perfil Caja no puede recargar ni devolver sin turno abierto.
- **Exportar a Excel** (Reportes): descarga los movimientos filtrados en CSV (separador `;`).

## Productos, comprobantes y estadísticas

- **Productos por punto de venta** (Configuración): nombre y precio, editables. En el cobro se tocan los productos y el servidor calcula el total con los precios guardados. También existe "Monto libre".
- **Comprobante** de recarga y de cobro, para mostrar o imprimir.
- **Estadísticas** en Inicio: ventas por hora (últimas 24 h), cobros, ticket promedio, hora pico y los 5 productos más vendidos.
- **Datos de demostración** (Configuración → Datos): solo en un sistema vacío; se quitan con "Borrar todos los datos".

## Celular, QR y consulta de saldo

- La pantalla se adapta al celular y se puede **instalar como app** (botón "Instalar app", solo en celulares y tablets).
- **Escanear QR** de la manilla con la cámara para cobrar (Chrome en Android, requiere HTTPS) o escribir el código.
- **Etiquetas QR** imprimibles por rango (Manillas). El QR abre `saldo.html?c=CODIGO`.
- **`/saldo.html`**: el cliente consulta estado y saldo de su manilla, sin nombre ni historial, con límite de 20 consultas por minuto por IP.

## Edición, ficha de manilla y auditoría

- Se pueden **editar** productos (nombre y precio), **renombrar** puntos (sus productos se actualizan) y editar nombre y perfil de usuarios. Si un usuario pasa de PIN a contraseña o al revés, queda sin clave hasta que se le asigne una nueva.
- **Ficha de manilla**: al tocar un código se ve el cliente, el saldo y todo su historial.
- **Registro de auditoría** (Reportes): creación, edición y borrado de puntos, productos, tipos, métodos y usuarios; cambios de clave, moneda y políticas; anulaciones; bloqueos por intentos fallidos; carga de demo y borrado de datos. No se borra con "Borrar todos los datos".

## Ejecutar en local

```
npm install
set DATABASE_URL=postgres://usuario:clave@localhost:5432/cashless
set ADMIN_PASSWORD=una-clave-de-8-o-mas
npm start
```

Abre http://localhost:3000

## Pruebas

```
set DATABASE_URL=postgres://usuario:clave@localhost:5432/cashless_test
npm test
```

Las pruebas borran y recrean las tablas de esa base: usa una base solo para pruebas.

## Desplegar en Coolify

1. En el mismo proyecto de Coolify, crea un recurso **PostgreSQL** y copia su URL de conexión interna.
2. En la aplicación `sistema-cashless`:
   - **Build Pack:** Nixpacks
   - **Is it a static site?:** desmarcado
   - **Port:** 3000
   - **Environment Variables:** `DATABASE_URL` = la URL interna del PostgreSQL, `ADMIN_PASSWORD` = contraseña inicial del Administrador, `NIXPACKS_NODE_VERSION=22`
3. Despliega. Al arrancar, el servidor crea las tablas y los 5 usuarios base.
4. Comprueba https://cashless.proshop.lat/api/salud → `{"ok":true}`

## API

| Método | Ruta | Perfil |
| --- | --- | --- |
| GET | /api/salud | — |
| GET | /api/usuarios | — (lista para la pantalla de ingreso) |
| POST | /api/login · /api/logout | — |
| GET | /api/yo | sesión iniciada |
| GET | /api/estado | sesión iniciada |
| PUT | /api/usuarios/:id/clave | Administrador |
| POST/DELETE | /api/puntos, /api/tipos, /api/metodos | Administrador |
| POST/DELETE | /api/usuarios | Administrador |
| PUT | /api/config | Administrador |
| POST | /api/reset | Administrador |
| POST | /api/manillas/registrar | Admin, Supervisor, Caja |
| POST | /api/manillas/:cod/activar · bloquear · liberar · reponer | Admin, Supervisor, Caja |
| POST | /api/recargas | Admin, Caja |
| POST | /api/cobros | Admin, Punto de consumo |
| POST | /api/cierre/:cod | Admin, Supervisor, Caja |
| POST | /api/movimientos/:id/anular | Admin, Supervisor |
| POST | /api/turno/abrir · /api/turno/cerrar | Admin, Caja |
| POST/PUT/DELETE | /api/productos | Administrador |
| PUT | /api/puntos/:nombre · /api/tipos/:nombre · /api/metodos/:nombre · /api/usuarios/:id | Administrador |
| GET | /api/manillas/:cod (ficha) | Admin, Supervisor, Caja, Contador |
| GET | /api/auditoria | Admin, Supervisor, Contador |
| GET | /api/saldo/:cod | público |
| POST | /api/demo | Administrador |
