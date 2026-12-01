# Sistema Cashless

Sistema cashless independiente con manillas NFC: servidor (Node.js + Express) y base de datos PostgreSQL. La pantalla web está en `public/index.html` y se comunica con la API en `/api`.

## Qué hace el servidor

- Guarda manillas, saldos, movimientos, puntos de consumo, usuarios y configuración en PostgreSQL. Es la única fuente de verdad del saldo.
- Cada operación de dinero (recarga, cobro, devolución, traspaso) corre en una transacción y bloquea la manilla mientras se actualiza, así dos cobros simultáneos nunca dejan el saldo en negativo.
- Un cobro reenviado por corte de conexión (misma clave `idem`) se registra una sola vez.
- Los montos se guardan en centavos enteros.
- Revisa el permiso del perfil en cada acción (Administrador, Supervisor, Caja / Recepción, Punto de consumo, Contador).
- Crea las tablas solo al arrancar si no existen.

Pendiente (siguiente paso): inicio de sesión con contraseña o PIN. Hoy el usuario que opera se envía en la cabecera `X-Usuario`, que la pantalla toma del selector de Sesión.

## Ejecutar en local

```
npm install
set DATABASE_URL=postgres://usuario:clave@localhost:5432/cashless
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
   - **Environment Variables:** `DATABASE_URL` = la URL interna del PostgreSQL
3. Despliega. Al arrancar, el servidor crea las tablas y los 5 usuarios base.
4. Comprueba https://cashless.proshop.lat/api/salud → `{"ok":true}`

## API

| Método | Ruta | Perfil |
| --- | --- | --- |
| GET | /api/salud | — |
| GET | /api/usuarios | — |
| GET | /api/estado | cualquier usuario |
| POST/DELETE | /api/puntos, /api/tipos, /api/metodos | Administrador |
| POST/DELETE | /api/usuarios | Administrador |
| PUT | /api/config | Administrador |
| POST | /api/reset | Administrador |
| POST | /api/manillas/registrar | Admin, Supervisor, Caja |
| POST | /api/manillas/:cod/activar · bloquear · liberar · reponer | Admin, Supervisor, Caja |
| POST | /api/recargas | Admin, Caja |
| POST | /api/cobros | Admin, Punto de consumo |
| POST | /api/cierre/:cod | Admin, Supervisor, Caja |
