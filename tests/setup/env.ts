// Gemeinsame Testumgebung. Vite belegt `BASE_URL` mit '/', die App erwartet dort die öffentliche URL.
process.env.BASE_URL = 'http://localhost:3000';
process.env.LOG_LEVEL ??= 'silent';
