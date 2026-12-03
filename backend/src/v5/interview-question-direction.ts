const candidateExperienceCues = [
  /[你您](?:本人|个人)?(?:的|在)?简历|[你您]的(?:求职|应聘|申请)(?:动机|原因|的岗位)/u,
  /[你您](?:有|曾有)[^。！？!?]{1,24}(?:发表记录|工作经历|项目经历|研究经历)/u,
  /[你您]的(?:作者位次|具体贡献|个人贡献|过往经历)|[你您]申请的(?:岗位|职位|方向)/u,
  /(?:介绍|说明|讲述|分享)(?:一下)?(?:[你您]|自己|本人)的(?:贡献|经历|项目|角色)/u,
  /(?:结合|举例说明)[^。！？!?]{0,45}(?:中|里)的一次[^。！？!?]{0,16}说明[你您]的/u,
  /(?:项目|经历|实验|论文)中[，,]\s*[你您]当时(?:如何|怎么|怎样|是否)/u,
  /\byour (?:resume|résumé|cv|past (?:work|experience|projects?)|previous (?:role|employer|projects?)|personal contribution|authorship(?: position)?)\b/iu,
  /\b(?:tell me about|describe|walk (?:me|us) through)\s+(?:an? (?:time|example) (?:when|where) you|your (?:previous|past) (?:projects?|experience))\b/iu,
  /\bwhat (?:was|were) your (?:specific )?(?:role|contributions?|responsibilities) (?:in|on|at|to)\b/iu,
]

/** Shared by generation and history. Only clear candidate-directed questions are flagged. */
export function isInterviewerQuestion(question: string): boolean {
  return candidateExperienceCues.some(cue => cue.test(question))
}
