-- 邀请奖励只允许后端 service_role 通过受控函数操作。
-- 旧迁移已创建表和函数，但没有封闭表级默认权限和 PUBLIC 函数执行权限。

alter table public.resume_referral_rewards enable row level security;
alter table public.resume_bonus_quotas enable row level security;

revoke all on table public.resume_referral_rewards from public, anon, authenticated, service_role;
revoke all on table public.resume_bonus_quotas from public, anon, authenticated, service_role;
grant select on table public.resume_bonus_quotas to service_role;

revoke all on function public.claim_referral_reward(uuid, uuid, text, uuid, integer) from public, anon, authenticated;
revoke all on function public.consume_referral_bonus(uuid) from public, anon, authenticated;
grant execute on function public.claim_referral_reward(uuid, uuid, text, uuid, integer) to service_role;
grant execute on function public.consume_referral_bonus(uuid) to service_role;

alter function public.claim_referral_reward(uuid, uuid, text, uuid, integer)
  set search_path = public, pg_temp;
alter function public.consume_referral_bonus(uuid)
  set search_path = public, pg_temp;
