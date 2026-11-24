import { useQuery } from '@tanstack/react-query';
import { dashboardService } from '../services/dashboard.service';
import { dashboardKeys } from '../../../utils/queryKeys';
import { useRouteScope } from '../../route-operations/hooks/useRouteScope';

export const useDashboardStats = () => {
  const { allowedRouteIds } = useRouteScope();
  return useQuery({
    queryKey: [...dashboardKeys.stats(), allowedRouteIds],
    queryFn: () => dashboardService.getStats(allowedRouteIds),
  });
};
