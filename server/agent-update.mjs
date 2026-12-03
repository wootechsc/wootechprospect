// Kept independent of server startup so persistence can be checked without a live CRM.
export function createAgentUpdateHandler(db) {
  return (req, res) => {
    const { name, role, niche, system_prompt, skills, tools, active, config } = req.body || {};
    if (skills !== undefined && (!Array.isArray(skills) || skills.some(id => typeof id !== 'string' || !id.trim()))) {
      return res.status(400).json({ error: 'Envie uma lista de identificadores de skills válidos.' });
    }
    if (tools !== undefined && (!Array.isArray(tools) || tools.some(id => typeof id !== 'string' || !id.trim()))) {
      return res.status(400).json({ error: 'Envie uma lista de identificadores de ferramentas válidos.' });
    }
    if (config !== undefined && (typeof config !== 'object' || config === null || Array.isArray(config))) {
      return res.status(400).json({ error: 'Configuração do agente inválida.' });
    }
    for (const value of [name, role, niche, system_prompt]) {
      if (value !== undefined && value !== null && typeof value !== 'string') {
        return res.status(400).json({ error: 'Os campos do agente devem ser textos.' });
      }
    }

    const cols = new Set(db.prepare('PRAGMA table_info(agents)').all().map((c) => c.name));
    const sets = [
      'name = COALESCE(?, name)',
      'role = COALESCE(?, role)',
      'niche = COALESCE(?, niche)',
      'system_prompt = COALESCE(?, system_prompt)',
      'skills_json = COALESCE(?, skills_json)',
    ];
    const params = [
      name?.trim() || null,
      role || null,
      niche?.trim() || null,
      system_prompt?.trim() || null,
      skills === undefined ? null : JSON.stringify([...new Set(skills)]),
    ];

    if (cols.has('tools_json') && tools !== undefined) {
      sets.push('tools_json = ?');
      params.push(JSON.stringify([...new Set(tools)]));
    }
    if (cols.has('active') && active !== undefined) {
      sets.push('active = ?');
      params.push(active ? 1 : 0);
    }
    if (cols.has('config_json') && config !== undefined) {
      sets.push('config_json = ?');
      params.push(JSON.stringify(config));
    }

    params.push(req.params.id);
    const result = db.prepare(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    if (!result.changes) return res.status(404).json({ error: 'Agente não encontrado.' });

    const saved = db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id);
    return res.json({
      ok: true,
      skills: JSON.parse(saved.skills_json || '[]'),
      ...(cols.has('tools_json') ? { tools: JSON.parse(saved.tools_json || '[]') } : {}),
      ...(cols.has('active') ? { active: Number(saved.active ?? 1) } : {}),
      ...(cols.has('config_json') ? { config: JSON.parse(saved.config_json || '{}') } : {}),
    });
  };
}
