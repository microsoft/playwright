/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import * as React from 'react';
import { msToString } from '@isomorphic/formatUtils';
import { useTraceModel } from './traceModelContext';
import './traceTimestamp.css';

export const TraceTimestamp: React.FC<{
  time: number;
}> = ({ time }) => {
  const model = useTraceModel();
  if (!model?.actions.length)
    return null;

  const wallTime = new Date(model.wallTimeOffset !== undefined ? model.wallTimeOffset + time : NaN);
  const date = !isNaN(wallTime.getTime()) ? wallTime : undefined;
  const title = date ? `${date.toLocaleString(undefined, { timeZoneName: 'short' })}\nUTC ${date.toISOString()}` : undefined;
  return <time className='trace-timestamp' dateTime={date?.toISOString()} title={title}>{msToString(time - model.startTime)}</time>;
};
