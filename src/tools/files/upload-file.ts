import { defineTool } from '../define.js';
import { fail, json } from '../shared/output.js';

export const uploadFile = defineTool({
  name: 'upload_file',
  description:
    'Get a one-time link for sending a file from your machine to this server, ' +
    'which cannot read your disk. ' +
    'Takes jpg, png and webp images and .cookbook files, up to 15 MB. ' +
    'Run the returned command with the real file path, ' +
    'then pass `source` wherever a tool takes a file path ' +
    '(create_recipe, set_recipe_photo, set_step_photo, import_recipe_file). One link per file.',
  hints: [],
  inputSchema: {},
  enabled: ({ uploads }) => !!uploads,
  run: async (_, { uploads }) => {
    if (!uploads) return fail('File uploads are not enabled on this server');
    const { url, source, expires } = await uploads.createLink();
    return json({ command: `curl -sS --fail-with-body -T <file> '${url}'`, source, expires });
  },
});
