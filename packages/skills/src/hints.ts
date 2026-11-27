/**
 * Department to project-evidence mapping.
 *
 * Sauron departments are coarse; this table is the bridge between "this repo has
 * React and Vite" and "frontend skills apply". Every entry is a literal string
 * matched against the fingerprint — no inference, no model call.
 */
export const DepartmentHints: Record<string, { packages: ReadonlyArray<string>; languages: ReadonlyArray<string> }> = {
  "ai-engineering": {
    packages: ["openai", "@anthropic-ai/sdk", "ai", "langchain", "llamaindex", "transformers", "torch", "sentence-transformers"],
    languages: ["python"],
  },
  architecture: {
    packages: ["nx", "turbo", "lerna", "pnpm", "@changesets/cli"],
    languages: ["typescript", "go", "rust", "java"],
  },
  backend: {
    packages: ["express", "fastify", "koa", "@nestjs/core", "hono", "django", "flask", "fastapi", "rails", "spring-boot", "actix-web", "axum"],
    languages: ["typescript", "python", "go", "rust", "java", "ruby"],
  },
  database: {
    packages: ["prisma", "@prisma/client", "drizzle-orm", "typeorm", "sequelize", "knex", "pg", "mysql2", "mongodb", "redis", "sqlalchemy", "alembic"],
    languages: ["sql"],
  },
  devops: {
    packages: ["docker", "kubernetes", "@actions/core", "aws-cdk-lib", "terraform", "ansible", "pulumi"],
    languages: ["dockerfile", "hcl", "yaml"],
  },
  frontend: {
    packages: ["react", "react-dom", "vue", "svelte", "@sveltejs/kit", "next", "nuxt", "solid-js", "astro", "tailwindcss", "@angular/core", "react-native", "expo"],
    languages: ["typescript", "css", "scss"],
  },
  quality: {
    packages: ["vitest", "jest", "playwright", "@playwright/test", "cypress", "eslint", "oxlint", "@biomejs/biome", "prettier", "pytest"],
    languages: ["typescript", "python"],
  },
  security: {
    packages: ["helmet", "passport", "jsonwebtoken", "bcrypt", "argon2", "express-rate-limit", "semgrep", "@sentry/node"],
    languages: ["typescript", "python", "go"],
  },
  workflow: {
    packages: [],
    languages: [],
  },
}

/** Token to department, used when the prompt names a domain the tree cannot show. */
export const TokenHints: Record<string, ReadonlyArray<string>> = {
  react: ["frontend"],
  nextjs: ["frontend"],
  vue: ["frontend"],
  svelte: ["frontend"],
  solid: ["frontend"],
  tailwind: ["frontend"],
  css: ["frontend"],
  animation: ["frontend"],
  accessibility: ["frontend"],
  accessible: ["frontend"],
  a11y: ["frontend"],
  keyboard: ["frontend"],
  responsive: ["frontend"],
  layout: ["frontend"],
  design: ["frontend"],
  api: ["backend", "architecture"],
  endpoint: ["backend"],
  rest: ["backend"],
  graphql: ["backend"],
  grpc: ["backend"],
  microservice: ["backend", "architecture"],
  sql: ["database"],
  postgres: ["database"],
  mysql: ["database"],
  sqlite: ["database"],
  migration: ["database"],
  schema: ["database"],
  index: ["database"],
  docker: ["devops"],
  kubernetes: ["devops"],
  terraform: ["devops"],
  deploy: ["devops"],
  pipeline: ["devops", "quality"],
  ci: ["devops", "quality"],
  test: ["quality"],
  testing: ["quality"],
  coverage: ["quality"],
  lint: ["quality"],
  performance: ["quality", "frontend"],
  profiling: ["quality"],
  benchmark: ["quality"],
  slow: ["quality"],
  refactor: ["quality", "architecture"],
  security: ["security"],
  auth: ["security"],
  oauth: ["security"],
  jwt: ["security"],
  xss: ["security"],
  injection: ["security"],
  llm: ["ai-engineering"],
  embedding: ["ai-engineering"],
  rag: ["ai-engineering"],
  prompt: ["ai-engineering"],
  agent: ["ai-engineering"],
  finetune: ["ai-engineering"],
  commit: ["workflow"],
  review: ["workflow"],
  pr: ["workflow"],
  documentation: ["workflow"],
  plan: ["workflow"],
  debug: ["workflow", "quality"],
}
