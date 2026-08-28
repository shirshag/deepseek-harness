#!/usr/bin/env node

import { Context } from '@gyaani/cordis'
import { pathToFileURL } from 'node:url'
import Loader from '@gyaani/cordis-plugin-loader'

const ctx = new Context()
ctx.baseUrl = pathToFileURL(process.cwd()).href + '/'

await ctx.plugin(Loader)
await ctx.loader.create({
  name: '@gyaani/cordis-plugin-include',
  config: {
    path: './cordis.yml',
  },
})
