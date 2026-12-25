import { makeApp } from './app';
import { db } from './lib/db';

const port = Number(process.env.PORT ?? 3000);
makeApp(db).listen(port, () => console.log(`Twiggy on http://localhost:${port}  (MCP: /mcp)`));
