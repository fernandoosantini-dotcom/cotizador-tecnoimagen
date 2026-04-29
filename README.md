# Cotizador TECNOIMAGEN - MVP ejecutable

Este paquete incluye una primera versión funcional del cotizador con:

- Frontend tipo app con React + Tailwind CDN.
- Backend API REST en Node.js sin dependencias externas.
- Persistencia local en `storage/db.json`.
- Cotizador con lógica de descuentos simple/combinada.
- TC tomado desde Google Sheet mediante tu Apps Script.
- Pedidos guardados en base de datos local.
- Leads “No tengo vendedor” guardados localmente y reenviados a Google Sheets.
- Panel admin con login.
- Productos editables.
- Configuración editable: IVA, TC, URL TC, webhook leads, URL popup, leyenda IIBB.
- Usuarios con roles: admin, comercial, lectura.
- Recuperación de clave preparada: en MVP escribe el token en la consola; en producción se conecta SMTP.
- Login Google/Apple del cliente preparado visualmente; falta conectar OAuth real en producción.

## Cómo ejecutarlo

1. Descomprimir el ZIP.
2. Abrir una terminal dentro de la carpeta.
3. Ejecutar:

```bash
npm start
```

4. Abrir:

- Cotizador: http://localhost:3000
- Admin: http://localhost:3000/admin.html

## Usuario admin inicial

```text
Email: admin@tecnoimagen.local
Clave: admin123
```

Cambiar la clave desde código/admin antes de usarlo con clientes reales.

## Importante sobre producción

Esta es una versión MVP local y económica para validar flujo completo. Para producción real se recomienda migrar:

- Persistencia de `storage/db.json` a MySQL/MariaDB o PostgreSQL.
- Autenticación cliente Google/Apple real con OAuth.
- SMTP real para recuperación de clave.
- Deploy en servidor con HTTPS.
- Dominio propio.

## API principal

- `GET /api/bootstrap`
- `POST /api/quote/calculate`
- `POST /api/orders`
- `POST /api/leads`
- `POST /api/login`
- `GET /api/admin/dashboard`
- `PUT /api/admin/settings`
- `POST /api/admin/products`
- `PUT /api/admin/products/:id`
- `POST /api/admin/users`

## Migración futura a Laravel + Filament

La estructura de datos está pensada para migrar luego a tablas:

- users
- products
- discount_rules
- settings
- orders
- order_items
- leads
- password_resets

