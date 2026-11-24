import { useCallback, useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase/client';
import { useAuth } from '../../auth/context/useAuth';
import { useRouteStore } from '../../../store/routeStore';

export interface ScopedRouteOption {
  id: string;
  code: string | null;
  name: string;
  is_active?: boolean;
}

/**
 * Routes the current user may work with: admins get every active route,
 * agents only the routes assigned to them in "Roles de rutas" (routes.agent_id).
 * RLS enforces the same rule; the explicit agent filter keeps the UI correct
 * even if a broader policy exists.
 */
const getScopedRoutes = async (profileId: string, isAdmin: boolean) => {
  let query = (supabase as any)
    .from('routes')
    .select('id, code, name, is_active')
    .eq('is_active', true);

  if (!isAdmin) query = query.eq('agent_id', profileId);

  const { data, error } = await query
    .order('sequence_order', { ascending: true })
    .order('name', { ascending: true });

  if (error) throw error;
  return (data || []) as ScopedRouteOption[];
};

export const useRouteScope = () => {
  const { profile, isAdmin } = useAuth();
  const { globalSelectedRouteId, setGlobalSelectedRouteId } = useRouteStore();
  const profileId = profile?.id;

  const { data: routeOptions = [], isLoading } = useQuery({
    queryKey: ['routes', 'scope', profileId, isAdmin],
    queryFn: () => getScopedRoutes(profileId as string, isAdmin),
    enabled: Boolean(profileId),
  });

  // Ignore a persisted selection that doesn't belong to this user's routes.
  // For non-admin agents, always default to their single route or first assigned route.
  const hasValidSelection = routeOptions.some((route) => route.id === globalSelectedRouteId);
  const selectedRouteId = hasValidSelection
    ? globalSelectedRouteId
    : !isAdmin && routeOptions.length > 0
      ? routeOptions[0].id
      : '';

  useEffect(() => {
    if (!isAdmin && routeOptions.length > 0 && !hasValidSelection) {
      setGlobalSelectedRouteId(routeOptions[0].id);
    }
  }, [hasValidSelection, isAdmin, routeOptions, setGlobalSelectedRouteId]);

  // null = no restriction (admin with "Todas las rutas").
  const allowedRouteIds = useMemo<string[] | null>(() => {
    if (selectedRouteId) return [selectedRouteId];
    if (isAdmin) return null;
    return routeOptions.map((route) => route.id);
  }, [isAdmin, routeOptions, selectedRouteId]);

  // Only match records that explicitly belong to the active/allowed route(s).
  // When allowedRouteIds is null (admin with "Todas las rutas"), all records match.
  const matchesRoute = useCallback(
    (routeId: string | null | undefined) => {
      if (!allowedRouteIds) return true;
      if (!routeId) return false;
      return allowedRouteIds.includes(routeId);
    },
    [allowedRouteIds],
  );

  return {
    isAdmin,
    isLoading,
    routeOptions,
    selectedRouteId,
    setSelectedRouteId: setGlobalSelectedRouteId,
    allowedRouteIds,
    matchesRoute,
  };
};
