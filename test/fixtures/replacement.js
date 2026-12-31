import { register, remove } from '@techspikes/attach'

remove('database')
register('database', 'replacement')
