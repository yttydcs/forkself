import type { QuestionItem } from './question-dialog'
import { isConfigurationRequest, type MessageInteraction, type QuestionReply } from './message-contract'

export const questionStages = { parent_session: '父会话', case_owner: 'Case 负责人', project_coordinator: '项目总控', human: '用户' }

export function questionResponder(item: MessageInteraction) {
  const result = item.resolution
  if (!result || item.status !== 'resolved') return undefined
  // Delegated replies all use the existing case_owner submission channel.
  if (result.via === 'case_owner' && item.caseStage) return questionStages[item.caseStage]
  return result.actorName || (result.actorUserId === item.ownerId ? '用户' : undefined)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && value.trim().length > 0
}

export function isNativeQuestion(item: MessageInteraction) {
  return item.harnessQuestion === true && typeof item.details.nativeRequestId === 'string'
}

export function parseQuestions(interaction: MessageInteraction): QuestionItem[] | null {
  const input = interaction.details
  if (!isObject(input) || !Array.isArray(input.questions) || !input.questions.length || input.questions.length > 16) return null
  const native = isNativeQuestion(interaction)
  const questions: QuestionItem[] = []
  for (const item of input.questions) {
    if (!isObject(item) || !validText(item.question) ||
      (item.is_multi_select !== undefined && typeof item.is_multi_select !== 'boolean')) return null
    const options = item.options
    if (!Array.isArray(options) || options.length > 32 || !options.every(validText) ||
      new Set(options.map(option => option.trim())).size !== options.length) return null
    if (item.multiple !== undefined && typeof item.multiple !== 'boolean') return null
    questions.push({ question: item.question, options, multiple: !native && (item.multiple === true || item.is_multi_select === true) })
  }
  return questions
}

function canReply(item: MessageInteraction, ownerId: string) {
  return Boolean(ownerId) && item.subjectKind === 'session' && item.ownerId === ownerId && item.canRespond &&
    item.status === 'open' && !item.resolution && (!item.expiresAt || Date.parse(item.expiresAt) > Date.now())
}

export function configurationOptions(item: MessageInteraction, ownerId: string) {
  if (!item.requestRef?.startsWith('cfg_') || !item.requestRef.slice(4).trim() || item.configurationRequest === false ||
    !canReply(item, ownerId) || item.caseStage !== 'human' || item.harnessQuestion || item.workCaseId ||
    !item.subjectId.trim() || !item.title.trim() || !item.summary.trim() ||
    (item.scope !== 'personal' && item.scope !== 'project') || (item.scope === 'project') !== Boolean(item.projectId?.trim())) return
  const action = item.details.configurationAction
  if ((action !== 'access' && action !== 'route') || item.options.some(option => option.externalAllowed !== false || !option.name.trim()) ||
    new Set(item.options.map(option => option.name.trim())).size !== item.options.length) return
  const allow = item.options.find(option => option.id === 'allow')
  const deny = item.options.find(option => option.id === 'deny')
  if (!allow || !deny) return
  // Older Controllers offered only temporary access and did not emit a platform marker.
  if (item.options.length === 2) return [deny, allow]
  const always = item.options.find(option => option.id === 'always')
  if (item.configurationRequest === true && action === 'access' && item.options.length === 3 && always) {
    return [deny, always, allow]
  }
}

export function isQuestion(item: MessageInteraction, ownerId: string) {
  if (isConfigurationRequest(item)) return false
  // Sharing a request format with tool permissions does not confer permission to answer them.
  const harness = item.harnessQuestion && item.requestRef?.startsWith('ask_')
  const work = item.scope === 'project' && item.workCaseId && item.requestRef?.startsWith('agentmsg_')
  return (harness || work) && item.caseStage && canReply(item, ownerId) && item.options.length === 0
}

export function questionReply(item: MessageInteraction, questions: QuestionItem[], answers: string[][]): QuestionReply {
  if (isNativeQuestion(item)) {
    if (answers.length !== questions.length || answers.some(values => values.length !== 1 || !values[0]?.trim())) {
      throw new Error('请为每道题选择一个选项或填写一条回答。')
    }
    return { questionAnswers: answers }
  }
  if (!item.harnessQuestion) return { answerText: answers[0][0].trim() }
  const reply = questions.map((item, index) => {
    const choices = answers[index].map(value => {
      const number = item.options.indexOf(value) + 1
      return number ? `[${number}] ${value}` : value
    })
    return `${index + 1}. ${item.question}\n${choices.join('、')}`
  }).join('\n\n')
  if (Array.from(reply).length > 8000) throw new Error('回答超过 8,000 字，请精简后再提交。')
  return { answerText: reply }
}
