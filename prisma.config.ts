import "dotenv/config";
import { defineConfig, env } from '@prisma/config';

export default defineConfig({
  // 1. 'schema' must be a string path pointing to your schema file
  schema: './prisma/schema.prisma', 
  
  // 2. 'datasource' is a separate, root-level property
  datasource: {
    url: env('DATABASE_URL'),
  },
});