# @techspikes/attach

[![AI Generated | Codex](https://img.shields.io/badge/AI%20Generated-Codex-blue?style=flat)](https://shields.io/)
[![Node.js CI](https://github.com/techspikes/attach/actions/workflows/ci.yml/badge.svg)](https://github.com/techspikes/attach/actions/workflows/ci.yml)
[![Coverage](https://codecov.io/gh/techspikes/attach/branch/main/graph/badge.svg)](https://app.codecov.io/gh/techspikes/attach)
[![neostandard javascript style](https://img.shields.io/badge/code_style-neostandard-brightgreen?style=flat)](https://github.com/neostandard/neostandard)
[![npm version](https://img.shields.io/npm/v/%40techspikes/attach?style=flat)](https://www.npmjs.com/package/@techspikes/attach)

Attach is a type-safe Node.js registry for switching implementations and resources between local development and production, with zero runtime dependencies.

In test-driven development (TDD), start with a minimal working implementation that runs entirely in your local environment.

In production, switch to the production implementation and connect to the services configured for that deployment, following the Twelve-Factor App approach. See [Config](https://12factor.net/config) and [Backing services](https://12factor.net/backing-services).

Use production-like services in integration tests when validating dev/prod parity. See [Dev/prod parity](https://12factor.net/dev-prod-parity).

## Usage

```sh
npm install @techspikes/attach
```

Load the appropriate module with Node.js `--import` to register values before the application starts. The application retrieves those values with `use`, using the same keys in each environment. A production preload can read deploy-specific configuration, such as database URLs, from environment variables.

`register(key, value)` registers any value under a string or symbol key and returns no value. If the key is already registered, it throws an error and leaves the original value in place, including when that value is `undefined`. An invalid key throws a `TypeError`.

`use(key)` returns the registered value. Repeated calls return the same value, so objects, functions, and promises are shared by reference. Functions are returned without being called. Using a key without a registered value throws an error.

Use `use(key, { optional: true })` to return `undefined` when no value is registered. The return value alone cannot distinguish an unregistered key from a key registered with `undefined`.

`remove(key)` removes the registration for a string or symbol key. It returns `true` if a registration was removed and `false` if the key was unregistered. An invalid key throws a `TypeError`. A later `register` can register that key again.

Use `remove(key, { ignoreInvalidKey: true })` to return `false` for a key that is neither a string nor a symbol.

Tests can remove a registration and provide a replacement before exercising application code, then remove the replacement afterward.

Registrations are shared within the loaded package instance, so tests that modify the same key must coordinate their execution. Removing a registration does not dispose of values already returned by `use`.

Registered values are stored in the loaded package instance in the current Node.js thread. Use a single installed copy for cooperating modules. Workers have separate state and preload modules independently. See the [Node.js CLI documentation](https://nodejs.org/api/cli.html#--importmodule) for preload ordering.

## Choosing keys

If the application owns the key, it can export a single `Symbol()` for its preload modules to import. Each call to `Symbol()` creates a distinct key, even when the descriptions match.

When a trusted third-party preload defines the key, prefer a documented, package-specific string key, such as `@example/dev-preload:database`. The preload registers the value under that string, and the application passes the same string to `use`. This keeps a development-only preload package out of the application's runtime dependencies and lets you select it at startup with `--import`.

Package-specific names reduce accidental collisions. Code that knows or guesses a string key or a `Symbol.for(name)` name can register a value under that key before the intended preload runs. Code that can access the registry and obtain an exported symbol can use it too. Only run preload modules you trust. Protecting against compromised dependencies requires controls outside the registry.

## Examples

### Basic usage

Register a value in a preload module and retrieve it from the application:

```js
// greeting-preload.mjs
import { register } from '@techspikes/attach'

register('greeting', 'Hello from the preload!')
```

```js
// greeting-app.mjs
import { use } from '@techspikes/attach'

console.log(use('greeting'))
```

```sh
node --import ./greeting-preload.mjs ./greeting-app.mjs
# Hello from the preload!
```

### Fastify: switching databases

This example uses Kysely 0.29 or later and switches between an in-memory PGlite database for local testing and PostgreSQL for production.

The plugin assigns the shared database to `request.db` for every request.

```js
// db-plugin.mjs
import fp from 'fastify-plugin'
import { use } from '@techspikes/attach'

export default fp(async function dbPlugin(fastify) {
  const database = use('database')

  fastify.decorateRequest('db')

  fastify.addHook('onRequest', async (request) => {
    request.db = database
  })

  fastify.addHook('onClose', async () => {
    await database.destroy()
  })
})
```

The local preload creates a database with sample data:

```js
// local-db.mjs
import { PGlite } from '@electric-sql/pglite'
import { Kysely, PGliteDialect } from 'kysely'
import { register } from '@techspikes/attach'

const database = new Kysely({
  dialect: new PGliteDialect({ pglite: new PGlite() })
})

await database.schema
  .createTable('person')
  .addColumn('name', 'text', (column) => column.notNull())
  .execute()

await database
  .insertInto('person')
  .values({ name: 'Ada' })
  .execute()

register('database', database)
```

The production preload connects to PostgreSQL:

```js
// production-db.mjs
import pg from 'pg'
import { Kysely, PostgresDialect } from 'kysely'
import { register } from '@techspikes/attach'

const database = new Kysely({
  dialect: new PostgresDialect({
    pool: new pg.Pool({ connectionString: process.env.DATABASE_URL })
  })
})

register('database', database)
```

The same application works with either preload:

```js
// app.mjs
import Fastify from 'fastify'
import dbPlugin from './db-plugin.mjs'

const app = Fastify()

app.register(dbPlugin)

app.get('/person', async (request) => {
  return await request.db
    .selectFrom('person')
    .select('name')
    .executeTakeFirstOrThrow()
})

await app.listen({ host: '0.0.0.0', port: 3000 })

process.once('SIGINT', async () => {
  await app.close()
})
```

Run the local example with Node.js:

```sh
node --import ./local-db.mjs ./app.mjs
# In another terminal:
curl http://127.0.0.1:3000/person
# {"name":"Ada"}
```

For production, create a PostgreSQL `person` table with a non-null `name` text column and at least one row, then set `DATABASE_URL` and run:

```sh
node --import ./production-db.mjs ./app.mjs
```

The production database must be available to test the production preload.

### Fastify: signing a JWT with a preloaded key

This example loads an RSA private key from an environment variable for local testing or from AWS Secrets Manager in production. Both preloads register the same key, so the application does not need to know where it came from.

The local preload reads a PEM-encoded private key from `SIGNING_PRIVATE_KEY`:

```js
// local-key.mjs
import { createPrivateKey } from 'node:crypto'
import { register } from '@techspikes/attach'

register('signingKey', createPrivateKey(process.env.SIGNING_PRIVATE_KEY))
```

The production preload retrieves a PEM-encoded key stored as the secret's `SecretString` using the AWS SDK for JavaScript (`@aws-sdk/client-secrets-manager`):

```js
// production-key.mjs
import { createPrivateKey } from 'node:crypto'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { register } from '@techspikes/attach'

const client = new SecretsManagerClient({})

const result = await client.send(
  new GetSecretValueCommand({ SecretId: process.env.SIGNING_KEY_SECRET_ID })
)

client.destroy()

register('signingKey', createPrivateKey(result.SecretString))
```

The Fastify application listens on the loopback interface and issues a short-lived JWT from `GET /demo-token`. Each token carries a demo purpose claim and a unique JWT ID (`jti`):

```js
// sign.mjs
import { createPublicKey, randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import jwt from '@fastify/jwt'
import { use } from '@techspikes/attach'

// Read the RSA private key registered by the preload at startup.
const signingKey = use('signingKey')

const app = Fastify()

// Supply the signing key and its corresponding public key as PEM.
await app.register(jwt, {
  secret: {
    private: signingKey.export({
      type: 'pkcs8',
      format: 'pem'
    }),
    public: createPublicKey(signingKey).export({
      type: 'spki',
      format: 'pem'
    })
  },
  sign: {
    algorithm: 'RS256',
    expiresIn: '5m'
  }
})

app.get('/demo-token', async (request, reply) => {
  reply.header('Cache-Control', 'no-store')

  // Issue a new demo token for each request.
  const token = await reply.jwtSign({
    purpose: 'demo',
    jti: randomUUID()
  })

  return { token }
})

await app.listen({ host: '0.0.0.0', port: 3000 })
```

For local testing, set `SIGNING_PRIVATE_KEY` to the full PEM contents and run:

```sh
node --import ./local-key.mjs ./sign.mjs
# In another terminal:
curl http://127.0.0.1:3000/demo-token
```

For production, store the full PEM contents as a secret string in Secrets Manager, set `SIGNING_KEY_SECRET_ID` to its name or ARN, and configure the AWS region and credentials using the SDK's default configuration. The AWS identity needs `secretsmanager:GetSecretValue` permission and, for a customer-managed encryption key, `kms:Decrypt` permission. Then run:

```sh
node --import ./production-key.mjs ./sign.mjs
```

Each preload reads the key once at startup; a running process retains that key until it restarts. See the [AWS Secrets Manager documentation](https://docs.aws.amazon.com/secretsmanager/latest/userguide/retrieving-secrets-javascript.html) for details on retrieving secrets.

## TypeScript

Extend `PreloadRegistry` with the keys and value types used by your application. Put this declaration in a module included in your TypeScript project and share it with both the application and its preload modules.

```ts
import { register, use } from '@techspikes/attach'

interface Database {
  query: () => number
}

declare module '@techspikes/attach' {
  interface PreloadRegistry {
    database: Database
  }
}

register('database', { query: () => 1 })

const database = use('database') // Database
const optionalDatabase = use('database', { optional: true }) // Database | undefined
```

`register` checks the value's type, and `use` infers it from the key. By default, `register`, `use`, and `remove` require a declared key. With `{ ignoreInvalidKey: true }`, `remove` also accepts a key of type `unknown`. For promises or functions, declare their types directly, such as `Promise<number>` or `() => Promise<number>`. Declarations from different modules are merged across the TypeScript project; repeated declarations of the same key must have the same type.

To use a symbol key, create and export a shared constant and declare it in the registry:

```ts
import '@techspikes/attach'

export const serviceKey = Symbol('service')

declare module '@techspikes/attach' {
  interface PreloadRegistry {
    [serviceKey]: string
  }
}
```

Both the application and its preload modules must import that same symbol.
