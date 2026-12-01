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
