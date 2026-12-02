export default {
  "title": "Управление провайдерами",
  "loading": "Загрузка провайдеров…",
  "unavailable": "Управление провайдерами пока недоступно",
  "empty": "Провайдеров пока нет",
  "status": {
    "connected": "Подключено",
    "error": "Ошибка",
    "unconfigured": "Не настроено"
  },
  "keySet": "ключ задан",
  "keyNotSet": "ключ не задан",
  "managedBadge": "OAuth",
  "kimiSubscription": "Подписка Kimi",
  "modelCount": "Моделей: {count}",
  "confirmDelete": "Подтвердить удаление?",
  "refresh": "Обновить",
  "delete": "Удалить",
  "refreshTitle": "Обновить {type}",
  "deleteTitle": "Удалить {type}",
  "loginKimi": "Войти в Kimi",
  "loginAnthropic": "Войти в Anthropic",
  "addProvider": "Добавить провайдера",
  "added": "Провайдер добавлен",
  "enterApiKey": "Введите ключ API",
  "optional": "Необязательно",
  "apiKeyRequired": "Ключ API не может быть пустым",
  "fieldId": "Название",
  "fieldProviderId": "ID",
  "editProviderId": "Изменить",
  "providerIdHint": "Сохраняется в config.toml и используется в качестве префикса ключей модели (например, kimi -m DeepSeek/deepseek-v4-pro); изменить его нельзя после создания провайдера",
  "fieldType": "Протокол API",
  "types": {
    "kimi": "Kimi",
    "openai": "OpenAI",
    "openai_responses": "OpenAI Responses",
    "anthropic": "Anthropic",
    "google-genai": "Google GenAI",
    "vertexai": "Vertex AI"
  },
  "fieldApiKey": "Ключ API",
  "apiKeyManaged": "Вход через OAuth выполнен",
  "apiKeySet": "Задан — введите новый ключ для замены",
  "showApiKey": "Показать ключ API",
  "hideApiKey": "Скрыть ключ API",
  "fieldBaseUrl": "Базовый URL",
  "baseUrlPlaceholder": "https://api.example.com/v1",
  "fieldModels": "Модели",
  "colModelId": "ID модели",
  "colContext": "Контекст",
  "colDisplayName": "Отображаемое название",
  "modelIdPlaceholder": "kimi-k3",
  "modelContextPlaceholder": "1048576",
  "modelNamePlaceholder": "Необязательно",
  "noModels": "Нет моделей",
  "addModel": "Добавить модель",
  "removeModel": "Удалить модель",
  "fieldDefaultModel": "Модель по умолчанию",
  "save": "Сохранить",
  "saved": "Провайдер сохранён",
  "deleteProvider": "Удалить провайдера",
  "deleteConfirm": "Удалить {id} и связанные модели ({count})?",
  "deleteConfirmYes": "Удалить",
  "add": "Добавить",
  "groupManaged": "Подписка Kimi",
  "groupCustom": "Пользовательские провайдеры",
  "managedBuiltin": "Встроенный",
  "loginAction": "Войти",
  "emptyCustom": "Пользовательских провайдеров пока нет",
  "emptyCustomHint": "Нажмите \"Добавить провайдера\" выше, чтобы начать",
  "pendingConfig": "Ожидает настройки",
  "managedAccount": "Аккаунт",
  "managedAccessMode": "Режим доступа",
  "managedOauth": "Подписка (OAuth)",
  "availableModels": "Доступные модели ({count})",
  "availableModelsLabel": "Доступные модели",
  "managedLoginTitle": "Войти в подписку Kimi",
  "managedLoginHint": "Войдите, чтобы использовать модели Kimi с автоматической синхронизацией квоты. Авторизация завершается в браузере.",
  "loginToSeeModels": "Доступно после входа",
  "refreshModels": "Обновить модели",
  "refreshModelsDone": "Модели обновлены",
  "refreshModelsFailed": "Не удалось обновить модели",
  "managedReadonly": "Встроенный провайдер. Конфигурация доступна только для чтения.",
  "chipManual": "Пользовательский",
  "presets": {
    "kimiForCoding": {
      "name": "Kimi For Coding",
      "desc": "Подписка Moonshot Coding Plan через ключ API"
    },
    "kimiForCodingGlobal": {
      "name": "Kimi For Coding (kimi.ai)",
      "desc": "Подписка Moonshot Coding Plan через ключ API · kimi.ai"
    },
    "zaiIntl": {
      "name": "Z.ai Coding Plan",
      "desc": "Модели GLM · подписка Coding Plan · z.ai"
    },
    "zaiCn": {
      "name": "BigModel Coding Plan",
      "desc": "Модели GLM · подписка Coding Plan · bigmodel.cn"
    },
    "deepseek": {
      "name": "DeepSeek",
      "desc": "Официальный API DeepSeek"
    },
    "minimaxIntl": {
      "name": "MiniMax Global",
      "desc": "Модели MiniMax M · подписка Token Plan · minimax.io"
    },
    "minimaxCn": {
      "name": "MiniMax",
      "desc": "Модели MiniMax M · подписка Token Plan · minimaxi.com"
    },
    "alibabaIntl": {
      "name": "Alibaba Coding Plan (alibabacloud.com)",
      "desc": "Qwen модели · Подписка на Coding Plan · alibabacloud.com"
    },
    "alibabaCn": {
      "name": "Alibaba Coding Plan (aliyun.com)",
      "desc": "Qwen модели · Подписка на Coding Plan · aliyun.com"
    }
  },
  "tags": {
    "codingPlan": "Coding Plan",
    "tokenPlan": "Token Plan",
    "paygo": "Оплата по мере использования"
  },
  "catalog": {
    "sourceCatalog": "Из models.dev",
    "sourceManual": "Вручную",
    "sourceRegistry": "Реестр",
    "registryHint": "Импортировать провайдеров и модели из реестра api.json; повторный импорт того же URL обновит его",
    "registryUrlLabel": "URL реестра",
    "registryImported": "Импортировано провайдеров: {count}",
    "searchPlaceholder": "Поиск провайдеров",
    "loading": "Загрузка каталога…",
    "loadError": "Не удалось загрузить каталог. Проверьте сеть и повторите попытку.",
    "retry": "Повторить",
    "empty": "Подходящих провайдеров нет",
    "rejected": "Нельзя импортировать",
    "rejectReason": {
      "unknown-explicit-type": "Неподдерживаемый протокол",
      "proprietary-sdk": "Проприетарный SDK — нельзя импортировать",
      "empty-base-url": "Пустой базовый URL",
      "placeholder-base-url": "Конечная точка содержит переменную окружения"
    },
    "backToList": "Вернуться к каталогу",
    "overwriteWarning": "Провайдер \"{name}\" уже использует этот ID; импорт перезапишет его конфигурацию и модели",
    "importAction": "Импортировать"
  },
  "fetchModels": {
    "button": "Получить список моделей",
    "done": "Список моделей обновлён (новых: {count})",
    "noNew": "Все удалённые модели уже есть в списке",
    "empty": "Конечная точка не вернула модели",
    "unsupportedType": "Vertex AI не поддерживает получение списков моделей",
    "error": {
      "auth": "Ошибка аутентификации. Проверьте ключ API.",
      "notFound": "Конечная точка списка моделей не найдена. Проверьте базовый URL.",
      "network": "Запрос не выполнен. Конечная точка может быть недоступна или заблокирована CORS.",
      "timeout": "Время ожидания запроса истекло. Повторите попытку позже.",
      "parse": "Нераспознанный формат ответа.",
      "http": "Запрос не выполнен (HTTP {status})"
    }
  },
  "error": {
    "nameRequired": "Название не может быть пустым",
    "idRequired": "Название не может быть пустым",
    "idInvalid": "Название должно начинаться с буквы или цифры и может содержать только буквы, цифры, \"-\", \"_\" и пробелы",
    "apiKeyRequired": "Ключ API не может быть пустым",
    "baseUrlRequired": "Базовый URL не может быть пустым",
    "registryUrlRequired": "URL реестра не может быть пустым",
    "modelRequired": "ID модели не может быть пустым",
    "contextSizeRequired": "Максимальный размер контекста не может быть пустым",
    "contextSizeInvalid": "Максимальный размер контекста должен быть положительным целым числом"
  },
  "hintClose": "Закрыть"
} as const;
