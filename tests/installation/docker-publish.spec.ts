/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import fs from 'fs';
import path from 'path';
import { test, expect } from './npmTest';

test('publishes the stable version-only Docker tag from Resolute', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44508' },
}, async ({ exec, writeFiles, tmpWorkspace }) => {
  test.skip(process.platform === 'win32', 'Docker publishing requires Bash.');

  await writeFiles({
    'utils/docker/publish_docker.sh': await fs.promises.readFile(path.join(__dirname, '../../utils/docker/publish_docker.sh'), 'utf8'),
    'utils/workspace.js': `console.log('1.66.0');`,
    'utils/docker/build.sh': '#!/usr/bin/env bash\nprintf "%s" "$2" > flavor\n',
    'utils/docker/oras/oras': '#!/usr/bin/env bash\nexit 0\n',
    'bin/docker': `#!/usr/bin/env bash
if [[ "$1" == "tag" ]]; then
  echo "%%tag $3 $(cat flavor)"
elif [[ "$1 $2" == "manifest create" ]]; then
  echo "%%manifest \${*:3}"
fi
`,
  });
  for (const file of ['utils/docker/build.sh', 'utils/docker/oras/oras', 'bin/docker'])
    await fs.promises.chmod(path.join(tmpWorkspace, file), 0o755);

  const output = await exec('bash utils/docker/publish_docker.sh stable', {
    env: { PATH: `${path.join(tmpWorkspace, 'bin')}${path.delimiter}${process.env.PATH}` },
  });
  const image = 'playwright.azurecr.io/public/playwright:v1.66.0';
  expect(output.split('\n').filter(line => /^%%tag .*:v1\.66\.0-(arm64|amd64) /.test(line))).toEqual([
    `%%tag ${image}-arm64 resolute`,
    `%%tag ${image}-amd64 resolute`,
  ]);
  expect(output).toContain(`%%manifest ${image} ${image}-amd64 ${image}-arm64`);
  for (const flavor of ['jammy', 'noble', 'resolute']) {
    for (const arch of ['arm64', 'amd64'])
      expect(output).toContain(`%%tag ${image}-${flavor}-${arch} ${flavor}`);
    expect(output).toContain(`%%manifest ${image}-${flavor} ${image}-${flavor}-amd64 ${image}-${flavor}-arm64`);
  }
});
