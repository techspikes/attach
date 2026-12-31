import { register } from '@techspikes/attach'

await new Promise((resolve) => setTimeout(resolve, 10))
register('database', 'ready')
