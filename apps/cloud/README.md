# Plansplease cloud

Run `npm ci` from the repository root. From `apps/cloud`, start Postgres and the service.

```sh
docker compose up -d --wait
DATABASE_URL=postgres://plansplease:plansplease@127.0.0.1:5432/plansplease npm run dev
```

Check the service with `curl http://localhost:3001/health`. Set `PORT` to change the HTTP port. The dev command also reads `DATABASE_URL` and `PORT` from an optional `.env` file in this directory.

To run the integration tests, set `TEST_DATABASE_URL` or `DATABASE_URL` and run `npm test` from this directory. The tests create and remove temporary schemas. Run `docker compose down` to stop Postgres.
