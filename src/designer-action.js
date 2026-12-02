'use strict';

// Serialized into page.evaluate; keep this function independent of Node.
async function designerAction({ action, payload }) {
  if (!location.pathname.startsWith('/iuap-yonbuilder-designer/')) {
    throw new Error('Expected an open YonBuilder designer page');
  }
  const context = document.modelContext;
  if (!context || typeof context.getTools !== 'function') {
    throw new Error('Designer modelContext unavailable');
  }
  const tools = await context.getTools();
  if (!action) {
    return tools.filter(tool => tool.name.startsWith('ai.')).map(tool => ({
      name: tool.name, description: tool.description, inputSchema: tool.inputSchema
    }));
  }
  const tool = tools.find(item => item.name === action);
  if (!tool) throw new Error('Designer action not registered: ' + action);
  return await context.executeTool(tool, payload);
}

module.exports = { designerAction };
