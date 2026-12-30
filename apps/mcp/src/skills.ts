import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import { z } from 'zod';
import { guarded, json } from './tools/shared.js';

interface SkillText { name: string; description: string; files: Map<string, string> }
export interface SkillSet { extension: SkillCatalog; skills: SkillText[] }

/** Reads one side's skills at start, so a broken skill stops the server instead of reaching an assistant. */
async function load(side: 'staff' | 'client'): Promise<SkillSet> {
  const root = new URL(`../skills/${side}/`, import.meta.url);
  const extension = await loadSkills(fileURLToPath(root), { strict: true, cacheHint: { ttlMs: 300_000, cacheScope: 'private' } });
  const skills = await Promise.all(extension.entries.map(async ({ uri, frontmatter, resources }) => {
    const folder = uri.slice(0, -'SKILL.md'.length);
    const paths = (Array.isArray(resources) ? resources : [{ uri }]).map((item) => item.uri.slice(folder.length));
    const files = await Promise.all(paths.map(async (path) => [path, await readFile(new URL(`${frontmatter.name}/${path}`, root), 'utf8')] as const));
    return { name: frontmatter.name, description: frontmatter.description, files: new Map(files) };
  }));
  return { extension, skills };
}

export const staffSkills = await load('staff');
export const clientSkills = await load('client');

/** The same skills as a tool, for assistants that cannot load skills from a server. */
export function registerSkillTool(server: McpServer, { skills }: SkillSet): void {
  const names = skills.map((item) => item.name);
  server.registerTool('get_skill', {
    description: `Step-by-step guidance for doing a contract task well. Read the matching one before you start, unless you already loaded that skill: ${names.join(', ')}. Without a name, lists them.`,
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { name: z.string().optional(), file: z.string().optional().describe('A file the skill points to, such as references/clauses.md') },
  }, async ({ name, file }): Promise<CallToolResult> => guarded(async () => {
    if (!name) return json(skills.map((item) => ({ name: item.name, description: item.description, files: [...item.files.keys()] })));
    const skill = skills.find((item) => item.name === name);
    if (!skill) throw new Error(`No such skill. Available: ${names.join(', ')}.`);
    const text = skill.files.get(file ?? 'SKILL.md');
    if (text === undefined) throw new Error(`No such file. Available: ${[...skill.files.keys()].join(', ')}.`);
    return { content: [{ type: 'text', text }] };
  }));
}
