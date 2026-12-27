import logging
from rest_framework import viewsets, status, generics, permissions
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.exceptions import NotFound, ValidationError
from django.db import IntegrityError
from django.db.models import Count, Max, Q, Subquery, OuterRef
from .models import SchoolClass, Subject, AcademicYear, SchoolSetting, AuditLog, Category, ServiceType, AgentFinding
from students.models import Student
from books.models import Book
from .serializers import (
    SchoolClassSerializer, SchoolClassReorderSerializer,
    SubjectSerializer, AcademicYearSerializer,
    SchoolSettingSerializer, AuditLogSerializer, CategorySerializer,
    PromoteAllSerializer, ServiceTypeSerializer, AgentFindingSerializer,
)
from accounts.permissions import require_permission, has_permission
from .services import promote_all as promote_all_service, auto_create_fee_schedules_for_service
from .audit import log_audit, AuditLogMixin
from .cache_headers import PrivateRefDataCacheMixin, apply_private_ref_cache

logger = logging.getLogger(__name__)

def _scheduler_job_id(pk):
    """Coerce a scheduler URL pk to int; non-integer ids are 404, not 502."""
    try:
        return int(pk)
    except (ValueError, TypeError):
        raise NotFound('Scheduled task not found')


class ClassViewSet(PrivateRefDataCacheMixin, AuditLogMixin, viewsets.ModelViewSet):
    # Perf: student + book counts only (both rendered: class cards show
    # studentCount, AccessoriesSection shows bookCount). subject_count was a
    # third correlated subquery no screen reads, so it stays dropped.
    queryset = SchoolClass.objects.annotate(
        student_count=Subquery(
            Student.objects.filter(school_class=OuterRef('pk'), deleted_at__isnull=True)
            .order_by().values('school_class').annotate(c=Count('pk')).values('c')
        ),
        book_count=Subquery(
            Book.objects.filter(school_class=OuterRef('pk'))
            .order_by().values('school_class').annotate(c=Count('pk')).values('c')
        ),
    )
    serializer_class = SchoolClassSerializer

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [require_permission('classes:read')()]
        return [require_permission('classes:write')()]

    def perform_create(self, serializer):
        if 'order' not in serializer.validated_data:
            max_order = SchoolClass.objects.aggregate(m=Max('order'))['m']
            next_order = 0 if max_order is None else max_order + 1
            serializer.save(order=next_order)
        else:
            serializer.save()

    @action(detail=False, methods=['post'])
    def reorder(self, request):
        serializer = SchoolClassReorderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        for idx, class_id in enumerate(serializer.validated_data['order']):
            SchoolClass.objects.filter(pk=class_id).update(order=idx)
        log_audit('reorder', 'class', details={'order': serializer.validated_data['order']}, request=request)
        return Response({'status': 'ok'})

    @action(detail=False, methods=['post'])
    def promote_all(self, request):
        serializer = PromoteAllSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        is_dry_run = request.query_params.get('dryRun') == 'true'

        try:
            result = promote_all_service(data, is_dry_run)
            if 'error' in result:
                return Response(
                    {'error': result['error']},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not is_dry_run:
                log_audit('promote_all', 'class', details=result, request=request)
            return Response(result)
        except IntegrityError as e:
            logger.exception('promote_all IntegrityError')
            return Response(
                {'error': f'Promotion conflict: {e}'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as e:
            logger.exception('promote_all failed')
            return Response(
                {'error': f'Promotion failed due to an internal error ({type(e).__name__}: {e}).'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )


class SubjectViewSet(viewsets.ModelViewSet):
    queryset = Subject.objects.select_related('school_class').all()
    serializer_class = SubjectSerializer
    filterset_fields = ['school_class_id']

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [require_permission('subjects:read')()]
        if self.action == 'destroy':
            return [require_permission('subjects:admin')()]
        return [require_permission('subjects:write')()]

    def get_queryset(self):
        qs = super().get_queryset()
        class_id = self.kwargs.get('class_id') or self.request.query_params.get('class_id')
        if class_id:
            qs = qs.filter(school_class_id=class_id)
        return qs

    def perform_create(self, serializer):
        class_id = self.kwargs.get('class_id')
        if class_id:
            max_order = Subject.objects.filter(school_class_id=class_id).order_by('-order').values_list('order', flat=True).first() or 0
            obj = serializer.save(school_class_id=class_id, order=max_order + 1)
        else:
            obj = serializer.save()
        log_audit('create', 'subject', entity_id=obj.pk, request=self.request)


class AcademicYearViewSet(PrivateRefDataCacheMixin, viewsets.ModelViewSet):
    queryset = AcademicYear.objects.all()
    serializer_class = AcademicYearSerializer

    def get_permissions(
self):
        if self.action in ['list', 'retrieve']:
            return [require_permission('academic-years:read')()]
        return [require_permission('academic-years:write')()]

    def perform_create(self, serializer):
        if serializer.validated_data.get('is_active'):
            AcademicYear.objects.filter(is_active=True).update(is_active=False)
        obj = serializer.save()
        log_audit('create', 'academic_year', entity_id=obj.pk, request=self.request)

    def perform_update(self, serializer):
        if serializer.validated_data.get('is_active'):
            AcademicYear.objects.filter(is_active=True).update(is_active=False)
        obj = serializer.save()
        log_audit('update', 'academic_year', entity_id=obj.pk, request=self.request)


def get_settings_summary():
    """The /settings/ summary dict, shared by SettingView and BootstrapView."""
    settings = {s.key: s.value for s in SchoolSetting.objects.all()}
    if not settings:
        settings = {
            'school_name': 'AL RAWA English School',
            'address': '',
            'phone': '',
            'email': '',
            'website': '',
        }
    return settings


class SettingView(generics.GenericAPIView):
    queryset = SchoolSetting.objects.all()
    serializer_class = SchoolSettingSerializer

    def get_permissions(self):
        if self.request.method == 'GET':
            return [require_permission('classes:read')()]
        return [require_permission('users:write')()]

    def get(self, request):
        key = request.query_params.get('key')
        if key:
            from django.shortcuts import get_object_or_404
            obj = get_object_or_404(SchoolSetting, key=key)
            return Response(SchoolSettingSerializer(obj).data)
        return apply_private_ref_cache(Response(get_settings_summary()))

    ALLOWED_SETTING_KEYS = {
        'school_name', 'address', 'phone', 'email', 'website',
        'academic_year', 'exam_type', 'exam_terms',
        'weekend_days',
    }

    def put(self, request):
        data = request.data
        unknown = [k for k in data if k not in self.ALLOWED_SETTING_KEYS and k != 'id']
        if unknown:
            raise ValidationError(f"Unknown setting keys: {', '.join(unknown)}")
        for key, value in data.items():
            if key == 'id':
                continue
            SchoolSetting.objects.update_or_create(
                key=key,
                defaults={'value': str(value) if value is not None else ''},
            )
        log_audit('update', 'setting', details={'keys': list(data.keys())}, request=request)
        settings = {s.key: s.value for s in SchoolSetting.objects.all()}
        return Response(settings)


class BootstrapView(generics.GenericAPIView):
    """One-request app bootstrap: counts + ref-data lists.

    Shape is EXACTLY::

        {counts: {students, teachers, staff, books},
         classes: [{id, name, order, studentCount}],
         academicYears: [{id, name, isActive, startDate, endDate}],
         settings: {<same keys as GET /settings/ summary>},
         expenseCategories: [{id, name, type}]}

    Every section reuses the underlying endpoint's queryset/serializer
    (including parent scoping in StudentViewSet.get_queryset), so counts
    match the list endpoints. Sections the caller may not read (per the
    same ``<resource>:read`` permission the list endpoint enforces)
    come back empty instead of leaking — authenticated-only, never
    public. No cache headers: rows are role-scoped per user.
    """
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        from students.views import StudentViewSet
        from teachers.views import TeacherViewSet
        from staff.views import StaffViewSet
        from books.views import BookViewSet

        user = request.user

        def scoped_qs(viewset_cls):
            vs = viewset_cls()
            vs.request = request
            vs.format_kwarg = None
            vs.kwargs = {}
            vs.action = 'list'
            return vs.get_queryset()

        if has_permission(user, 'students:read'):
            student_count = scoped_qs(StudentViewSet).count()
        else:
            student_count = 0
        if has_permission(user, 'teachers:read'):
            teacher_count = scoped_qs(TeacherViewSet).count()
        else:
            teacher_count = 0
        if has_permission(user, 'staff:read'):
            staff_count = scoped_qs(StaffViewSet).count()
        else:
            staff_count = 0
        if has_permission(user, 'books:read'):
            book_count = scoped_qs(BookViewSet).count()
        else:
            book_count = 0

        if has_permission(user, 'classes:read'):
            class_rows = SchoolClassSerializer(
                scoped_qs(ClassViewSet), many=True
            ).data
            classes = [{
                'id': c['id'],
                'name': c['name'],
                'order': c['order'],
                'studentCount': c.get('studentCount') or 0,
            } for c in class_rows]
        else:
            classes = []

        if has_permission(user, 'academic-years:read'):
            year_rows = AcademicYearSerializer(
                scoped_qs(AcademicYearViewSet), many=True
            ).data
            academic_years = [{
                'id': y['id'],
                'name': y['name'],
                'isActive': y.get('isActive', False),
                'startDate': y.get('startDate'),
                'endDate': y.get('endDate'),
            } for y in year_rows]
        else:
            academic_years = []

        # SettingView.get gates GET on classes:read — same gate here.
        settings = get_settings_summary() if has_permission(user, 'classes:read') else {}

        if has_permission(user, 'finance:read'):
            expense_categories = CategorySerializer(
                Category.objects.filter(type='EXPENSE'), many=True
            ).data
        else:
            expense_categories = []

        return Response({
            'counts': {
                'students': student_count,
                'teachers': teacher_count,
                'staff': staff_count,
                'books': book_count,
            },
            'classes': classes,
            'academicYears': academic_years,
            'settings': settings,
            'expenseCategories': expense_categories,
        })


class AuditLogViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AuditLog.objects.all()
    serializer_class = AuditLogSerializer
    permission_classes = [require_permission('audit:read')]
    filterset_fields = ['action', 'entity_type', 'user_id']
    search_fields = ['entity_id', 'details']
    ordering_fields = ['created_at']
    ordering = ['-created_at']


class AgentFindingViewSet(viewsets.ModelViewSet):
    """The agents' message board (Phase 1).

    Findings are filed server-side via core.findings (no HTTP create);
    admins triage here with ack/resolve, and the digest command reads the
    open rows to compose the morning message.
    """

    queryset = AgentFinding.objects.all()
    serializer_class = AgentFindingSerializer
    filterset_fields = ['agent', 'severity', 'status', 'entity_type']
    ordering_fields = ['created_at', 'updated_at']
    ordering = ['-created_at']

    def get_permissions(self):
        return [require_permission('audit:read')()]

    def create(self, request, *args, **kwargs):
        # Findings are filed server-side via core.findings — no HTTP create,
        # so a client can never forge or spam the board.
        from rest_framework.exceptions import MethodNotAllowed
        raise MethodNotAllowed('POST')

    def update(self, request, *args, **kwargs):
        # Mutations go through ack/resolve only (they write audit rows).
        from rest_framework.exceptions import MethodNotAllowed
        raise MethodNotAllowed('PUT')

    def partial_update(self, request, *args, **kwargs):
        from rest_framework.exceptions import MethodNotAllowed
        raise MethodNotAllowed('PATCH')

    def destroy(self, request, *args, **kwargs):
        from rest_framework.exceptions import MethodNotAllowed
        raise MethodNotAllowed('DELETE')

    def _transition(self, request, pk, to_status):
        from core.audit import log_audit
        finding = self.get_object()
        resolution = str(request.data.get('resolution', ''))[:500]
        finding.status = to_status
        if resolution:
            finding.resolution = resolution
        finding.save(update_fields=['status', 'resolution', 'updated_at'])
        log_audit(to_status, 'agent_finding', entity_id=str(finding.pk),
                  request=request,
                  details={'agent': finding.agent, 'summary': finding.summary,
                           'resolution': finding.resolution})
        return Response(self.get_serializer(finding).data)

    @action(detail=True, methods=['post'])
    def ack(self, request, pk=None):
        return self._transition(request, pk, 'acked')

    @action(detail=True, methods=['post'])
    def resolve(self, request, pk=None):
        return self._transition(request, pk, 'resolved')


class CategoryViewSet(PrivateRefDataCacheMixin, AuditLogMixin, viewsets.ModelViewSet):
    queryset = Category.objects.all()
    serializer_class = CategorySerializer

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [require_permission('finance:read')()]
        return [require_permission('finance:write')()]

    def get_queryset(self):
        qs = super().get_queryset()
        type_filter = self.request.query_params.get('type')
        if type_filter:
            qs = qs.filter(type=type_filter.upper())
        return qs


class DashboardSummaryView(generics.GenericAPIView):
    permission_classes = [require_permission('students:read')]

    def get(self, request):
        from django.core.cache import cache
        from students.models import Student
        from teachers.models import Teacher
        from staff.models import Staff
        from .models import SchoolClass
        from books.models import Book

        cache_key = 'dashboard_summary'
        data = cache.get(cache_key)
        if data is None:
            data = {
                'studentCount': Student.objects.filter(deleted_at__isnull=True).count(),
                'teacherCount': Teacher.objects.filter(deleted_at__isnull=True).count(),
                'staffCount': Staff.objects.filter(deleted_at__isnull=True).count(),
                'classCount': SchoolClass.objects.count(),
                'bookCount': Book.objects.count(),
            }
            cache.set(cache_key, data, 60)
        return Response(data)


class SetupStatusView(generics.GenericAPIView):
    permission_classes = []

    def get(self, request):
        from accounts.models import User
        has_users = User.objects.exists()
        return Response({
            'initialized': has_users,
        })


class SetupInitView(generics.GenericAPIView):
    permission_classes = []
    throttle_scope = 'setup'

    def post(self, request):
        from django.db import transaction
        from accounts.models import User
        from accounts.serializers import RegisterSerializer
        with transaction.atomic():
            if User.objects.select_for_update().exists():
                return Response({'error': 'Setup already completed. Use normal registration.'}, status=403)
            serializer = RegisterSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            user = serializer.save()
            user.role = 'admin'
            user.email_verified = True
            user.save(update_fields=['role', 'email_verified'])
        return Response({
            'user': {'id': str(user.id), 'name': user.name, 'email': user.email, 'role': user.role}
        })


class ServiceTypeViewSet(viewsets.ModelViewSet):
    queryset = ServiceType.objects.all()
    serializer_class = ServiceTypeSerializer

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [require_permission('classes:read')()]
        return [require_permission('finance:write')()]

    def perform_create(self, serializer):
        obj = serializer.save()
        # Auto-create FeeSchedules for all active academic years
        created = auto_create_fee_schedules_for_service(obj)
        log_audit('create', 'service_type', entity_id=obj.pk, request=self.request)
        if created:
            logger.info(f'Auto-created {len(created)} FeeSchedules for ServiceType "{obj.name}"')


class SchedulerViewSet(viewsets.ViewSet):
    """Admin-only: manage Alwaysdata scheduled tasks (cron jobs) + run now.

    GET    /api/scheduler/                 -> list jobs (and config status)
    POST   /api/scheduler/                 -> create a job
    GET    /api/scheduler/<id>/            -> one job
    PUT    /api/scheduler/<id>/            -> update a job
    DELETE /api/scheduler/<id>/            -> delete a job
    POST   /api/scheduler/<id>/run/        -> run the command now (subprocess)
    POST   /api/scheduler/dry-run/         -> run send_due_reminders --dry-run
    """

    permission_classes = [require_permission('finance:admin')]
    def list(self, request):
        from . import scheduler as svc
        try:
            jobs = svc.list_jobs()
            return Response({
                'configured': True,
                'jobs': [j.to_public() for j in jobs],
            })
        except svc.SchedulerConfigError as exc:
            return Response({'configured': False, 'error': str(exc), 'jobs': []})
        except Exception as exc:
            logger.exception('scheduler.list failed')
            return Response(
                {'configured': True, 'error': f'Alwaysdata API error: {exc}', 'jobs': []},
                status=status.HTTP_502_BAD_GATEWAY,
            )

    def retrieve(self, request, pk=None):
        from . import scheduler as svc
        job_id = _scheduler_job_id(pk)
        try:
            job = svc.get_job(job_id)
            return Response(job.to_public())
        except svc.SchedulerConfigError as exc:
            return Response({'configured': False, 'error': str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except Exception as exc:
            logger.exception('scheduler.retrieve failed')
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    def create(self, request):
        from . import scheduler as svc
        data = request.data
        try:
            job = svc.create_job(
                crontab_syntax=data.get('crontabSyntax') or data.get('crontab_syntax'),
                argument=data.get('argument'),
                ssh_user=int(data['sshUser']) if str(data.get('sshUser', '')).isdigit() else data.get('sshUser'),
                working_directory=data.get('workingDirectory') or data.get('working_directory'),
                annotation=data.get('annotation'),
                is_disabled=bool(data.get('isDisabled', data.get('is_disabled', False))),
            )
            log_audit('create', 'scheduled_task', entity_id=job.id, request=request,
                      details={'annotation': job.annotation})
            return Response(job.to_public(), status=status.HTTP_201_CREATED)
        except svc.SchedulerConfigError as exc:
            return Response({'configured': False, 'error': str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except Exception as exc:
            logger.exception('scheduler.create failed')
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    def update(self, request, pk=None):
        from . import scheduler as svc
        data = request.data
        job_id = _scheduler_job_id(pk)
        try:
            job = svc.update_job(
                job_id,
                crontab_syntax=data.get('crontabSyntax') or data.get('crontab_syntax'),
                argument=data.get('argument'),
                ssh_user=data.get('sshUser') or data.get('ssh_user'),
                working_directory=data.get('workingDirectory') or data.get('working_directory'),
                annotation=data.get('annotation'),
                is_disabled=data.get('isDisabled', data.get('is_disabled')),
            )
            log_audit('update', 'scheduled_task', entity_id=job.id, request=request,
                      details={'annotation': job.annotation})
            return Response(job.to_public())
        except svc.SchedulerConfigError as exc:
            return Response({'configured': False, 'error': str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except Exception as exc:
            logger.exception('scheduler.update failed')
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    def destroy(self, request, pk=None):
        from . import scheduler as svc
        job_id = _scheduler_job_id(pk)
        try:
            svc.delete_job(job_id)
            log_audit('delete', 'scheduled_task', entity_id=pk, request=request)
            return Response(status=status.HTTP_204_NO_CONTENT)
        except svc.SchedulerConfigError as exc:
            return Response({'configured': False, 'error': str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except Exception as exc:
            logger.exception('scheduler.destroy failed')
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    @action(detail=True, methods=['post'])
    def run(self, request, pk=None):
        from . import scheduler as svc
        job_id = _scheduler_job_id(pk)
        try:
            job = svc.get_job(job_id)
        except svc.SchedulerConfigError as exc:
            return Response({'configured': False, 'error': str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except Exception as exc:
            logger.exception('scheduler.run get_job failed')
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

        # Extract the management-command name from the cron argument,
        # e.g. "…/manage.py send_due_reminders" -> "send_due_reminders".
        arg = job.argument or ''
        command = arg.strip().split()[-1] if arg.strip() else 'send_due_reminders'
        if command.endswith('.py'):
            command = 'send_due_reminders'
        log_audit('run', 'scheduled_task', entity_id=job.id, request=request,
                  details={'command': command})
        try:
            result = svc.run_command_now(command)
            return Response(result)
        except Exception as exc:
            logger.exception('scheduler.run failed')
            return Response({'ok': False, 'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    @action(detail=False, methods=['post'], url_path='dry-run')
    def dry_run(self, request):
        from . import scheduler as svc
        log_audit('run', 'scheduled_task', entity_id=None, request=request,
                  details={'command': 'send_due_reminders --dry-run'})
        try:
            result = svc.run_command_now('send_due_reminders', '--dry-run')
            return Response(result)
        except Exception as exc:
            logger.exception('scheduler.dry_run failed')
            return Response({'ok': False, 'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

